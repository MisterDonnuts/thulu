package entitlements_test

import (
	"context"
	"fmt"
	"math"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/entitlements"
)

type sim struct {
	t     *testing.T
	s     *entitlements.Store
	clk   *clock
	ws    string
	tick  time.Duration
	seq   int
	pods  []*simPod
	log   []simEvent
	limit int
}

type simPod struct {
	key        string
	start, end time.Time
	sandbox    bool
	reported   bool
}

type simEvent struct {
	at      time.Time
	ok      bool
	refusal entitlements.Refusal
	notice  int
	used    float64
}

func newSim(t *testing.T, plan entitlements.Plan, agents int, at time.Time) *sim {
	t.Helper()
	s, c := storeAt(t, entitlements.PlanTrial, at)
	m := &sim{t: t, s: s, clk: c, ws: "ws-sim", tick: 15 * time.Minute}
	if plan != entitlements.PlanTrial {
		if err := s.ApplyPlan(m.ws, plan, agents, 0); err != nil {
			t.Fatal(err)
		}
	}
	e, err := s.Get(m.ws)
	if err != nil {
		t.Fatal(err)
	}
	m.limit = e.ConcurrencyLimit
	return m
}

func (m *sim) now() time.Time { return m.clk.Now() }

func (m *sim) running() int {
	n := 0
	for _, p := range m.pods {
		if m.now().Before(p.end) {
			n++
		}
	}
	return n
}

func (m *sim) launch(d time.Duration) simEvent {
	m.t.Helper()
	a, err := m.s.AdmitRun(context.Background(), m.ws)
	if err != nil {
		m.t.Fatal(err)
	}
	ev := simEvent{at: m.now(), ok: a.OK, refusal: a.Refusal, notice: a.Notice, used: a.Usage.UsedHours}
	m.log = append(m.log, ev)
	if a.OK {
		m.seq++
		m.pods = append(m.pods, &simPod{key: fmt.Sprintf("pod-%d", m.seq), start: m.now(), end: m.now().Add(d)})
	}
	return ev
}

func (m *sim) sample() []entitlements.PodSample {
	var out []entitlements.PodSample
	keep := m.pods[:0]
	for _, p := range m.pods {
		ps := entitlements.PodSample{Key: p.key, WorkspaceID: m.ws, StartedAt: p.start, Sandbox: p.sandbox}
		if !m.now().Before(p.end) {
			if p.reported {
				continue
			}
			ps.EndedAt = p.end
			p.reported = true
		}
		out = append(out, ps)
		keep = append(keep, p)
	}
	m.pods = keep
	return out
}

func (m *sim) meterNow() {
	m.t.Helper()
	if err := m.s.Meter(context.Background(), m.sample(), m.now()); err != nil {
		m.t.Fatal(err)
	}
}

func (m *sim) busy(until time.Time, d time.Duration) {
	m.t.Helper()
	for m.now().Before(until) {
		for m.running() < m.limit {
			if !m.launch(d).ok {
				break
			}
		}
		m.clk.Add(m.tick)
		m.meterNow()
	}
}

func (m *sim) idle(until time.Time) {
	m.t.Helper()
	for m.now().Before(until) {
		m.clk.Add(m.tick)
		m.meterNow()
	}
}

func (m *sim) usage() entitlements.HourUsage {
	m.t.Helper()
	u, err := m.s.HourUsage(context.Background(), m.ws)
	if err != nil {
		m.t.Fatal(err)
	}
	return u
}

func (m *sim) notices() []simEvent {
	var out []simEvent
	for _, e := range m.log {
		if e.notice > 0 {
			out = append(out, e)
		}
	}
	return out
}

func (m *sim) firstRefusal() (simEvent, bool) {
	for _, e := range m.log {
		if !e.ok {
			return e, true
		}
	}
	return simEvent{}, false
}

func (m *sim) report() []entitlements.ExtraHoursReport {
	m.t.Helper()
	if err := m.s.SetBillingCustomer(m.ws, "cus_sim"); err != nil {
		m.t.Fatal(err)
	}
	r := &recordingReporter{}
	if err := m.s.ReportClosedMonths(context.Background(), r); err != nil {
		m.t.Fatal(err)
	}
	return r.got
}

func day(d, h int) time.Time { return time.Date(2026, 12, d, h, 0, 0, 0, time.UTC) }

func TestScenario_StarterBusyAllMonth(t *testing.T) {
	m := newSim(t, entitlements.PlanStarter, 0, day(1, 0))
	m.busy(day(31, 23), 3*time.Hour)

	n := m.notices()
	if len(n) != 2 || n[0].notice != 80 || n[1].notice != 100 {
		t.Fatalf("notices = %+v, want 80 then 100, once each", n)
	}
	if n[0].used < 160 || n[0].used >= 200 || n[1].used < 200 {
		t.Errorf("80 notice at %v h and 100 notice at %v h", n[0].used, n[1].used)
	}
	first, ok := m.firstRefusal()
	if !ok || first.refusal != entitlements.RefusedCap {
		t.Fatalf("first refusal = %+v, want the cap", first)
	}
	if first.used < 400 {
		t.Errorf("refused at %v h, before the cap (200 included + 200 extra)", first.used)
	}
	for _, e := range m.log {
		if e.at.After(first.at) && e.ok {
			t.Fatalf("launch admitted at %v after the cap was reached at %v", e.at, first.at)
		}
	}
	dec, err := m.s.HourUsage(context.Background(), m.ws)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("December: %v h used, cap reached at %v (%v h), launches tried in the month: %d",
		dec.UsedHours, first.at.Format("Jan 2 15:04"), first.used, len(m.log))
	if dec.UsedHours < 400 || dec.UsedHours > 406 {
		t.Errorf("December used %v h, want 400 to 406 (at most 2 agents × 3 h past the cap)", dec.UsedHours)
	}
	m.idle(time.Date(2027, 1, 1, 0, 15, 0, 0, time.UTC))
	got := m.report()
	if len(got) != 1 || got[0].Period != "2026-12" || got[0].Hours != 200 {
		t.Fatalf("Stripe report = %+v, want 200 extra hours for 2026-12 ($10 cap)", got)
	}

	if ev := m.launch(3 * time.Hour); !ev.ok || ev.used != 0 {
		t.Fatalf("first January launch = %+v, want admitted with 0 h", ev)
	}
}

func TestScenario_TrialHoursDoNotResetWithTheMonth(t *testing.T) {
	m := newSim(t, entitlements.PlanTrial, 0, day(20, 9))
	m.busy(day(31, 23), 2*time.Hour)

	first, ok := m.firstRefusal()
	if !ok || first.refusal != entitlements.RefusedTrialHours {
		t.Fatalf("first refusal = %+v, want trial_hours (the trial has no extra hours)", first)
	}
	if u := m.usage(); u.UsedHours < 50 || u.UsedHours > 54 {
		t.Errorf("trial used %v h in December, want 50 to 54", u.UsedHours)
	}
	m.busy(time.Date(2027, 1, 2, 0, 0, 0, 0, time.UTC), 2*time.Hour)
	for _, e := range m.log {
		if e.at.Year() == 2027 && e.ok {
			t.Fatalf("trial admitted a run on %v with its 50 h already spent", e.at)
		}
	}
	if u := m.usage(); u.UsedHours < 50 || u.IncludedHours != 50 || !u.Trial || !u.ResetsAt.Equal(u.TrialEndsAt) {
		t.Errorf("January usage = %+v, want the trial's total against its 50 h, ending with the trial", u)
	}
	if len(m.report()) != 0 {
		t.Error("a trial never reports extra hours")
	}
}

func TestScenario_TrialEndsByDateThenUpgrade(t *testing.T) {
	m := newSim(t, entitlements.PlanTrial, 0, day(1, 9))
	m.launch(time.Hour)
	m.idle(day(31, 9))
	if ev := m.launch(time.Hour); ev.ok || ev.refusal != entitlements.RefusedTrialEnded {
		t.Fatalf("day 30 launch = %+v, want trial_ended", ev)
	}
	if err := m.s.ApplyPlan(m.ws, entitlements.PlanStarter, 0, 0); err != nil {
		t.Fatal(err)
	}
	if ev := m.launch(time.Hour); !ev.ok {
		t.Fatalf("after moving to Starter = %+v, want admitted", ev)
	}
}

func TestScenario_CanceledMidMonth(t *testing.T) {
	m := newSim(t, entitlements.PlanStarter, 0, day(1, 0))
	m.busy(day(10, 0), 4*time.Hour)
	m.busy(day(10, 0), 4*time.Hour)
	if err := m.s.SetExtraHoursCap(m.ws, 100); err != nil {
		t.Fatal(err)
	}
	if ev := m.launch(4 * time.Hour); !ev.ok {
		t.Fatalf("after raising the cap = %+v", ev)
	}
	m.idle(day(10, 1))
	if err := m.s.SetPlan(m.ws, entitlements.PlanInactive); err != nil {
		t.Fatal(err)
	}
	if ev := m.launch(time.Hour); ev.ok || ev.refusal != entitlements.RefusedPlanInactive {
		t.Fatalf("after cancel = %+v, want plan_inactive", ev)
	}
	before := m.usage().UsedHours
	m.idle(day(10, 6))
	after := m.usage().UsedHours
	if after-before < 2.9 || after-before > 3.1 {
		t.Errorf("the run going at cancel added %v h, want the 3 h it had left", after-before)
	}
	m.clk.Add(30 * 24 * time.Hour)
	got := m.report()
	want := int(math.Floor(after - 200))
	if len(got) != 1 || got[0].Hours != want {
		t.Fatalf("report = %+v, want %d extra hours billed with Starter's terms and the $100 cap", got, want)
	}
}

func TestScenario_PlanChangesMidMonth(t *testing.T) {
	m := newSim(t, entitlements.PlanTeam, 4, day(1, 0))
	addHours(t, m.s, m.ws, "2026-12", 350)

	if err := m.s.ApplyPlan(m.ws, entitlements.PlanStarter, 0, 0); err != nil {
		t.Fatal(err)
	}
	if ev := m.launch(time.Hour); !ev.ok {
		t.Fatalf("downgrade with room under the cap = %+v", ev)
	}
	addHours(t, m.s, m.ws, "2026-12", 60)
	if ev := m.launch(time.Hour); ev.ok || ev.refusal != entitlements.RefusedCap {
		t.Fatalf("410 h on Starter = %+v, want the cap", ev)
	}

	if err := m.s.ApplyPlan(m.ws, entitlements.PlanTeam, 10, 0); err != nil {
		t.Fatal(err)
	}
	if ev := m.launch(time.Hour); !ev.ok || ev.notice != 0 {
		t.Fatalf("after the upgrade = %+v, want admitted without a notice (41%%)", ev)
	}
	addHours(t, m.s, m.ws, "2026-12", 400)
	if ev := m.launch(time.Hour); !ev.ok || ev.notice != 80 {
		t.Fatalf("810 of 1,000 h = %+v, want the 80 notice again", ev)
	}
}

func TestScenario_CapChanges(t *testing.T) {
	m := newSim(t, entitlements.PlanTeam, 2, day(1, 0))
	addHours(t, m.s, m.ws, "2026-12", 300)
	if ev := m.launch(time.Hour); !ev.ok {
		t.Fatalf("$5 under a $10 cap = %+v", ev)
	}
	if err := m.s.SetExtraHoursCap(m.ws, 4); err != nil {
		t.Fatal(err)
	}
	if ev := m.launch(time.Hour); ev.ok || ev.refusal != entitlements.RefusedCap {
		t.Fatalf("cap lowered under what was spent = %+v, want the cap", ev)
	}
	if err := m.s.SetExtraHoursCap(m.ws, 0); err != nil {
		t.Fatal(err)
	}
	if ev := m.launch(time.Hour); ev.ok || ev.refusal != entitlements.RefusedHours {
		t.Fatalf("cap 0 past the included hours = %+v, want hours", ev)
	}
	if err := m.s.SetExtraHoursCap(m.ws, 25); err != nil {
		t.Fatal(err)
	}
	if ev := m.launch(time.Hour); !ev.ok {
		t.Fatalf("cap raised to $25 = %+v", ev)
	}
}

func TestScenario_RunAcrossNewYear(t *testing.T) {
	m := newSim(t, entitlements.PlanStarter, 0, day(31, 22))
	addHours(t, m.s, m.ws, "2026-12", 250)
	if ev := m.launch(4 * time.Hour); !ev.ok {
		t.Fatalf("launch on the 31st = %+v", ev)
	}
	m.idle(time.Date(2027, 1, 1, 6, 0, 0, 0, time.UTC))
	if u := m.usage(); u.Period != "2027-01" || u.UsedHours != 2 {
		t.Fatalf("January = %+v, want the 2 h of the run after midnight", u)
	}
	got := m.report()
	if len(got) != 1 || got[0].Period != "2026-12" || got[0].Hours != 52 {
		t.Fatalf("report = %+v, want 52 extra hours for December (250 + 2 − 200)", got)
	}
}

func TestScenario_DaemonDownForHours(t *testing.T) {
	m := newSim(t, entitlements.PlanStarter, 0, day(5, 8))
	m.launch(10 * time.Hour)
	m.launch(2 * time.Hour)
	m.idle(day(5, 9))
	m.clk.Add(4 * time.Hour)
	m.pods = m.pods[:1]
	m.meterNow()
	if u := m.usage(); u.UsedHours != 6 {
		t.Fatalf("after the outage = %v h, want 6 (5 h of the long pod, 1 h of the short one)", u.UsedHours)
	}
	m.idle(day(5, 20))
	if u := m.usage(); u.UsedHours != 11 {
		t.Errorf("at the end = %v h, want 11 (10 + the 1 h sampled before the outage)", u.UsedHours)
	}
}

func TestScenario_SandboxHalf(t *testing.T) {
	m := newSim(t, entitlements.PlanStarter, 0, day(2, 0))
	m.launch(24 * time.Hour)
	m.pods = append(m.pods, &simPod{key: "sandbox", start: m.now(), end: m.now().Add(24 * time.Hour), sandbox: true})
	m.idle(day(3, 1))
	if u := m.usage(); u.UsedHours != 36 {
		t.Fatalf("one agent + one sandbox for a day = %v h, want 36", u.UsedHours)
	}
}

func TestScenario_NeverRefused(t *testing.T) {
	m := newSim(t, entitlements.PlanSelfHosted, 0, day(1, 0))
	addHours(t, m.s, m.ws, "2026-12", 5000)
	if ev := m.launch(time.Hour); !ev.ok {
		t.Fatalf("self-hosted = %+v", ev)
	}
	s, _ := storeAt(t, entitlements.PlanTrial, day(1, 0))
	s.ExemptWorkspace("ops")
	addHours(t, s, "ops", "2026-12", 5000)
	if a := admit(t, s, "ops"); !a.OK {
		t.Fatalf("exempt workspace = %+v", a)
	}
}
