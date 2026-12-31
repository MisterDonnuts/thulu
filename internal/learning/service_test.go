package learning_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/learning"
	"github.com/MisterDonnuts/thulu/internal/testpg"
)

type fakeSource struct {
	facts   *learning.Facts
	lib     learning.Library
	answer  string
	cost    float64
	asked   int
	applied []learning.Proposal
	usage   map[string]int
}

func (f *fakeSource) Facts(context.Context, string, string, time.Time) (*learning.Facts, error) {
	c := *f.facts
	return &c, nil
}
func (f *fakeSource) Library(context.Context, string, *learning.Facts) (learning.Library, error) {
	return f.lib, nil
}
func (f *fakeSource) Asker(context.Context, string, learning.Settings) (learning.Asker, string, error) {
	return f, "anthropic", nil
}
func (f *fakeSource) Ask(_ context.Context, system, user string, _ int) (learning.Answer, error) {
	f.asked++
	if !strings.Contains(system, "You have no tools") || !strings.Contains(user, "## Signals") {
		return learning.Answer{}, errors.New("unexpected prompt")
	}
	return learning.Answer{Text: f.answer, Model: "claude-haiku-5-5", InputTokens: 900, OutputTokens: 100, CostUSD: f.cost}, nil
}
func (f *fakeSource) Apply(_ context.Context, p *learning.Proposal, _ string) (int64, error) {
	f.applied = append(f.applied, *p)
	return 7, nil
}
func (f *fakeSource) SkillUsage(context.Context, string, time.Time) (map[string]int, error) {
	return f.usage, nil
}

var now = time.Now().UTC().Truncate(time.Second)

func setup(t *testing.T) (*learning.Service, *fakeSource) {
	t.Helper()
	st, err := learning.NewStore(testpg.New(t))
	if err != nil {
		t.Fatal(err)
	}
	src := &fakeSource{
		facts: &learning.Facts{WorkspaceID: "w", TaskID: "t1", Title: "Fix login", Outcome: learning.OutcomeMerged, ProjectIDs: []string{"p1"},
			Runs: []learning.Run{{SessionID: "sess1", Agent: "dev", Stage: "doing", ProjectID: "p1", Started: now.Add(-time.Hour), Finished: now,
				Steps: []learning.Step{
					{Turn: 1, Tool: "Bash", Input: "npx jest", IsError: true, Result: "heap out of memory"},
					{Turn: 2, Tool: "Bash", Input: "npx jest --maxWorkers=2"},
				}}}},
		lib: learning.Library{Projects: []learning.ProjectKnowledge{{ID: "p1", Name: "web", Rules: "- Use pnpm."}}, Agents: []string{"dev"}},
	}
	return &learning.Service{Store: st, Source: src, Now: func() time.Time { return now }}, src
}

func enable(t *testing.T, svc *learning.Service, mod func(*learning.Settings)) {
	t.Helper()
	set := learning.DefaultSettings()
	set.Enabled = true
	if mod != nil {
		mod(&set)
	}
	if err := svc.Store.PutSettings(context.Background(), "w", "ana", set); err != nil {
		t.Fatal(err)
	}
}

func TestService_OffByDefault(t *testing.T) {
	svc, src := setup(t)
	got, rv, err := svc.OnTaskClosed(context.Background(), "w", "t1")
	if err != nil || got != nil || rv != nil {
		t.Fatalf("got %v, %v, %v", got, rv, err)
	}
	if svc.RunOne(context.Background()) || src.asked != 0 {
		t.Fatal("a review ran with learning off")
	}
}

func TestService_CloseReviewProposeApprove(t *testing.T) {
	ctx := context.Background()
	svc, src := setup(t)
	enable(t, svc, nil)
	mark, left, err := svc.Store.AddMark(ctx, learning.Signal{WorkspaceID: "w", TaskID: "t1", Agent: "dev", Stage: "doing", At: now.Add(-30 * time.Minute),
		Evidence: learning.Evidence{Mark: &learning.Mark{Kind: learning.MarkPitfall, Summary: "jest needs --maxWorkers=2", WhyUseful: "OOM", Scope: learning.ScopeProject}}}, "inst1", 1)
	if err != nil || left != 0 {
		t.Fatalf("mark: %v, left %d", err, left)
	}
	if _, _, err := svc.Store.AddMark(ctx, learning.Signal{WorkspaceID: "w", TaskID: "t1", Evidence: learning.Evidence{Mark: &learning.Mark{Summary: "x"}}}, "inst1", 1); !errors.Is(err, learning.ErrMarkLimit) {
		t.Fatalf("second mark: %v", err)
	}

	signals, rv, err := svc.OnTaskClosed(ctx, "w", "t1")
	if err != nil || rv == nil {
		t.Fatalf("close: %v, review %v", err, rv)
	}
	if len(signals) != 2 || signals[0].SessionID != "sess1" || signals[0].ProjectID != "p1" {
		t.Fatalf("signals = %+v", signals)
	}
	var fix string
	for _, s := range signals {
		if s.Type == learning.SignalErrorFix {
			fix = s.ID
		}
	}
	src.answer = `{"lessons":[{"target_type":"project_rule","target":"p1","operation":"patch","title":"Limit jest workers",` +
		`"new_text":"- Run jest with --maxWorkers=2.","rationale":"OOM twice","signal_ids":["` + mark.ID + `","` + fix + `"],"confidence":"high"},` +
		`{"target_type":"project_rule","target":"p9","operation":"patch","title":"bad","new_text":"x","signal_ids":["` + fix + `"]}]}`
	src.cost = 0.01
	if !svc.RunOne(ctx) {
		t.Fatal("no review ran")
	}
	revs, _ := svc.Store.Reviews(ctx, "w", "t1", 5)
	if revs[0].Status != learning.ReviewDone || revs[0].Lessons != 1 || revs[0].CostUSD != 0.01 || revs[0].Model != "claude-haiku-5-5" {
		t.Fatalf("review = %+v", revs[0])
	}
	pending, _ := svc.Store.Proposals(ctx, learning.ProposalFilter{WorkspaceID: "w", Status: learning.StatusPending})
	if len(pending) != 1 || pending[0].Confidence != learning.ConfidenceHigh {
		t.Fatalf("pending = %+v", pending)
	}

	src.facts.TaskID = "t2"
	if _, err := svc.Store.SaveSignals(ctx, []learning.Signal{{WorkspaceID: "w", TaskID: "t2", Type: learning.SignalQuestion, Weight: 3, At: now}}); err != nil {
		t.Fatal(err)
	}
	t2, _ := svc.Store.Signals(ctx, "w", "t2", time.Time{})
	src.answer = `{"lessons":[{"target_type":"project_rule","target":"p1","operation":"patch","title":"Jest workers",` +
		`"new_text":"- Run jest with --maxWorkers=2","rationale":"again","signal_ids":["` + t2[0].ID + `"],"confidence":"low"}]}`
	if _, err := svc.Store.CreateReview(ctx, "w", "t2", 3, time.Time{}); err != nil {
		t.Fatal(err)
	}
	svc.RunOne(ctx)
	pending, _ = svc.Store.Proposals(ctx, learning.ProposalFilter{WorkspaceID: "w", Status: learning.StatusPending})
	if len(pending) != 1 || pending[0].SeenIn != 2 || len(pending[0].TaskIDs) != 2 {
		t.Fatalf("merge: %+v", pending)
	}
	if wss, _ := svc.Store.EnabledWorkspaces(ctx); len(wss) != 1 || wss[0] != "w" {
		t.Fatalf("enabled = %v", wss)
	}

	got, err := svc.Approve(ctx, "w", pending[0].ID, "ana", "- Run jest with --maxWorkers=2 (OOM otherwise).")
	if err != nil || got.Status != learning.StatusApproved || got.Applied != 7 || got.DecidedBy != "ana" {
		t.Fatalf("approve: %+v, %v", got, err)
	}
	if len(src.applied) != 1 || src.applied[0].NewText != "- Run jest with --maxWorkers=2 (OOM otherwise)." {
		t.Fatalf("applied = %+v", src.applied)
	}
	if _, err := svc.Reject(ctx, "w", pending[0].ID, "bob", "late"); !errors.Is(err, learning.ErrNotPending) {
		t.Fatalf("second decision: %v", err)
	}
	if _, err := svc.Approve(ctx, "other", pending[0].ID, "eve", ""); !errors.Is(err, learning.ErrNotFound) {
		t.Fatalf("other workspace: %v", err)
	}

	st, err := svc.Store.Stats(ctx, "w", now)
	if err != nil || st.Decided != 1 || st.Acceptance != 1 || st.Reviews != 2 || st.MonthCostUSD != 0.02 {
		t.Fatalf("stats = %+v, %v", st, err)
	}
}

func TestService_RejectedLessonsStayRejected(t *testing.T) {
	ctx := context.Background()
	svc, src := setup(t)
	enable(t, svc, nil)
	_, rv, _ := svc.OnTaskClosed(ctx, "w", "t1")
	if rv == nil {
		t.Fatal("no review")
	}
	sigs, _ := svc.Store.Signals(ctx, "w", "t1", time.Time{})
	src.answer = `{"lessons":[{"target_type":"team_convention","operation":"suggest","title":"Tabs","new_text":"Use tabs.","signal_ids":["` + sigs[0].ID + `"]}]}`
	svc.RunOne(ctx)
	p, _ := svc.Store.Proposals(ctx, learning.ProposalFilter{WorkspaceID: "w"})
	if _, err := svc.Reject(ctx, "w", p[0].ID, "ana", "we use spaces"); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Store.CreateReview(ctx, "w", "t1", 3, time.Time{}); err != nil {
		t.Fatal(err)
	}
	svc.RunOne(ctx)
	if p, _ = svc.Store.Proposals(ctx, learning.ProposalFilter{WorkspaceID: "w", Status: learning.StatusPending}); len(p) != 0 {
		t.Fatalf("rejected lesson came back: %+v", p)
	}
	if rj, _ := svc.Store.Rejections(ctx, "w", 5); len(rj) != 1 || rj[0].Reason != "we use spaces" {
		t.Fatalf("rejections = %+v", rj)
	}
}

func TestService_BudgetHoldsReviewsUntilNextMonth(t *testing.T) {
	ctx := context.Background()
	svc, src := setup(t)
	enable(t, svc, func(s *learning.Settings) { s.MonthlyBudgetUSD = 0.01 })
	src.answer, src.cost = `{"lessons":[]}`, 0.02
	if _, err := svc.Store.CreateReview(ctx, "w", "t1", 3, time.Time{}); err != nil {
		t.Fatal(err)
	}
	svc.RunOne(ctx)
	if _, err := svc.Store.CreateReview(ctx, "w", "t2", 3, time.Time{}); err != nil {
		t.Fatal(err)
	}
	svc.RunOne(ctx)
	if src.asked != 1 {
		t.Fatalf("asked %d times past the budget", src.asked)
	}
	revs, _ := svc.Store.Reviews(ctx, "w", "t2", 1)
	if revs[0].Status != learning.ReviewWaitingBudget {
		t.Fatalf("status = %s", revs[0].Status)
	}
	if n, _ := svc.Store.RequeueWaiting(ctx, time.Now().Add(time.Hour)); n != 1 {
		t.Fatalf("requeued %d", n)
	}
}

func TestService_ConsolidateProposesRemovingUnusedLearnedSkills(t *testing.T) {
	ctx := context.Background()
	svc, src := setup(t)
	enable(t, svc, nil)
	old, _, err := svc.Store.AddProposal(ctx, learning.Proposal{WorkspaceID: "w", TargetType: learning.TargetSkill, Target: "jest-tips",
		Operation: learning.OpCreate, Title: "Jest", NewText: "Use --ci.", Confidence: learning.ConfidenceHigh})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Store.Decide(ctx, "w", old.ID, learning.StatusApproved, "", "ana", "", 1); err != nil {
		t.Fatal(err)
	}
	svc.Now = func() time.Time { return now.Add(31 * 24 * time.Hour) }
	src.usage = map[string]int{"jest-tips": 1}
	if err := svc.Consolidate(ctx, "w"); err != nil {
		t.Fatal(err)
	}
	if p, _ := svc.Store.Proposals(ctx, learning.ProposalFilter{WorkspaceID: "w", Status: learning.StatusPending}); len(p) != 0 {
		t.Fatalf("a used skill got a removal: %+v", p)
	}
	svc.Now = func() time.Time { return now.Add(39 * 24 * time.Hour) }
	src.usage = nil
	if err := svc.Consolidate(ctx, "w"); err != nil {
		t.Fatal(err)
	}
	p, _ := svc.Store.Proposals(ctx, learning.ProposalFilter{WorkspaceID: "w", Status: learning.StatusPending})
	if len(p) != 1 || p[0].Operation != learning.OpDelete || p[0].Target != "jest-tips" {
		t.Fatalf("removal = %+v", p)
	}
}

func TestStore_SettingsDefaultsAndLimits(t *testing.T) {
	ctx := context.Background()
	svc, _ := setup(t)
	got, err := svc.Store.Settings(ctx, "w")
	if err != nil || got != learning.DefaultSettings() {
		t.Fatalf("defaults = %+v, %v", got, err)
	}
	bad := learning.DefaultSettings()
	bad.TriggerScore = 0
	if err := svc.Store.PutSettings(ctx, "w", "ana", bad); err == nil {
		t.Fatal("trigger 0 accepted")
	}
}
