package evidence_test

import (
	"encoding/json"
	"reflect"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/evidence"
)

func TestProdSafe(t *testing.T) {
	plain := json.RawMessage(`{"steps":[{"kind":"goto","url":"/"},{"kind":"click","target":"Buy"}]}`)
	marked := json.RawMessage(`{"steps":[{"kind":"goto","url":"/"},{"kind":"click","target":"Buy","label":"Pay","side_effect":true}]}`)
	changes := json.RawMessage(`{"title":"Checkout","changes_data":true,"steps":[{"kind":"goto","url":"/"}]}`)
	pass := &evidence.Run{Outcome: evidence.OutcomePass}
	writes := &evidence.Run{Outcome: evidence.OutcomePass, Writes: []evidence.Write{
		{Method: "POST", Path: "/api/cart", Count: 3}, {Method: "PUT", Path: "/api/me", Count: 1}}}
	fail := &evidence.Run{Outcome: evidence.OutcomeFail, Writes: []evidence.Write{{Method: "POST", Path: "/x", Count: 9}}}
	for _, tc := range []struct {
		name string
		take json.RawMessage
		runs []*evidence.Run
		want evidence.ProdSafeVerdict
	}{
		{"side effect step", marked, []*evidence.Run{pass}, evidence.ProdSafeVerdict{Code: evidence.ProdSafeSideEffectStep,
			Args: map[string]any{"label": "Pay"}}},
		{"take changes data", changes, []*evidence.Run{pass}, evidence.ProdSafeVerdict{Code: evidence.ProdSafeSideEffectStep,
			Args: map[string]any{"label": "Checkout"}}},
		{"never passed", plain, []*evidence.Run{fail}, evidence.ProdSafeVerdict{Code: evidence.ProdSafeNotVerified, Args: map[string]any{}}},
		{"no runs", plain, nil, evidence.ProdSafeVerdict{Code: evidence.ProdSafeNotVerified, Args: map[string]any{}}},
		{"writes", plain, []*evidence.Run{pass, writes, fail}, evidence.ProdSafeVerdict{Code: evidence.ProdSafeWrites,
			Args: map[string]any{"method": "POST", "path": "/api/cart", "more": 1}}},
		{"read only", plain, []*evidence.Run{pass, fail}, evidence.ProdSafeVerdict{Safe: true, Code: evidence.ProdSafeReadOnly,
			Args: map[string]any{}}},
	} {
		if got := evidence.ProdSafe(tc.take, tc.runs); !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s: %+v, want %+v", tc.name, got, tc.want)
		}
	}
}

func TestRunOutcome(t *testing.T) {
	take := json.RawMessage(`{"steps":[{"kind":"goto","url":"/"},{"kind":"viewport"},{"kind":"click","target":"Login"},
		{"kind":"verify","case":"logged in"},{"kind":"click","target":"Logout"}]}`)
	for _, tc := range []struct {
		name         string
		run          evidence.Run
		outcome, why string
	}{
		{"pass", evidence.Run{Status: evidence.RunPass}, evidence.OutcomePass, ""},
		{"blocked", evidence.Run{Status: evidence.RunBlocked}, evidence.OutcomeBlocked, ""},
		{"error", evidence.Run{Status: evidence.RunError}, evidence.OutcomeNotRun, evidence.CauseRunnerLost},
		{"canceled", evidence.Run{Status: evidence.RunCanceled}, evidence.OutcomeNotRun, evidence.CauseRunnerLost},
		{"app down at goto", evidence.Run{Status: evidence.RunFail, Failures: []evidence.Failure{{Step: 0}}},
			evidence.OutcomeNotRun, evidence.CauseAppUnavailable},
		{"app down at first click", evidence.Run{Status: evidence.RunFail, Failures: []evidence.Failure{{Step: 2}}},
			evidence.OutcomeNotRun, evidence.CauseAppUnavailable},
		{"later step", evidence.Run{Status: evidence.RunFail, Failures: []evidence.Failure{{Step: 4}}}, evidence.OutcomeFail, ""},
		{"measured check", evidence.Run{Status: evidence.RunFail, Failures: []evidence.Failure{{Step: 0}},
			Checks: []evidence.Check{{Measured: true}}}, evidence.OutcomeFail, ""},
		{"running", evidence.Run{Status: evidence.RunRunning}, "", ""},
	} {
		o, why := evidence.RunOutcome(&tc.run, take)
		if o != tc.outcome || why != tc.why {
			t.Errorf("%s: %s/%s, want %s/%s", tc.name, o, why, tc.outcome, tc.why)
		}
	}
}

func TestClassifySource(t *testing.T) {
	at := func(m int) time.Time { return time.Date(2026, 12, 1, 10, m, 0, 0, time.UTC) }
	take := json.RawMessage(`{"steps":[]}`)
	for _, tc := range []struct {
		name       string
		runs       []evidence.SourceRun
		take       json.RawMessage
		ok         bool
		suggestion string
	}{
		{"no runs", nil, take, false, ""},
		{"latest fail", []evidence.SourceRun{{Verdict: "pass", RanAt: at(1)}, {Verdict: "fail", RanAt: at(2)}}, take, false, ""},
		{"fail then waived", []evidence.SourceRun{{Verdict: "fail", RanAt: at(1)}, {Verdict: "waived", RanAt: at(2)}}, take, false, ""},
		{"pass with take", []evidence.SourceRun{{Verdict: "fail", RanAt: at(1)}, {Verdict: "pass", RanAt: at(2)}}, take, true, evidence.SuggestAdd},
		{"pass without take", []evidence.SourceRun{{Verdict: "pass", RanAt: at(1)}}, nil, true, evidence.SuggestBlocked},
		{"blocked", []evidence.SourceRun{{Verdict: "blocked", RanAt: at(1)}}, take, true, evidence.SuggestBlocked},
		{"only waived", []evidence.SourceRun{{Verdict: "waived", RanAt: at(1)}}, take, true, evidence.SuggestBlocked},
	} {
		ok, sug, _ := evidence.ClassifySource(evidence.CandidateSource{Runs: tc.runs, Take: tc.take})
		if ok != tc.ok || sug != tc.suggestion {
			t.Errorf("%s: %v %s, want %v %s", tc.name, ok, sug, tc.ok, tc.suggestion)
		}
	}
}

func TestStepSignatureAndSimilarity(t *testing.T) {
	a := json.RawMessage(`{"steps":[{"kind":"goto","url":"https://a.example.com/login?x=1"},{"kind":"fill","target":"Email ","value":"a@b"},
		{"kind":"click","target":"Sign  in"},{"kind":"verify","case":"x"}]}`)
	b := json.RawMessage(`{"steps":[{"kind":"goto","url":"https://staging.example.com/login"},{"kind":"fill","target":"email","value":"other"},
		{"kind":"click","target":"sign in"}]}`)
	sig := evidence.StepSignature(a)
	if !reflect.DeepEqual(sig, []string{"goto|/login", "fill|email", "click|sign in"}) {
		t.Fatalf("signature: %v", sig)
	}
	if s := evidence.Similarity(sig, evidence.StepSignature(b)); s != 1 {
		t.Fatalf("hosts and values ignored: %v", s)
	}
	reordered := []string{"click|sign in", "goto|/login", "fill|email"}
	if s := evidence.Similarity(sig, reordered); s >= 0.85 || s < 0.6 {
		t.Fatalf("reordered: %v", s)
	}
	if s := evidence.Similarity(sig, []string{"goto|/cart", "click|buy"}); s != 0 {
		t.Fatalf("different targets: %v", s)
	}
}

func TestMergeTakes(t *testing.T) {
	primary := json.RawMessage(`{"version":1,"steps":[{"kind":"goto","url":"/"},{"kind":"click","target":"Login"},
		{"kind":"verify","case":"form shown"},{"kind":"click","target":"Send"}]}`)
	secondary := json.RawMessage(`{"version":1,"steps":[{"kind":"goto","url":"/"},{"kind":"click","target":"Login"},
		{"kind":"verify","case":"form shown"},{"kind":"verify","case":"logo shown"},{"kind":"click","target":"Send"},
		{"kind":"verify","case":"welcome"},{"kind":"click","target":"Elsewhere"},{"kind":"verify","case":"orphan"}]}`)
	merged, dropped, err := evidence.MergeTakes(primary, secondary)
	if err != nil {
		t.Fatal(err)
	}
	var got struct {
		Steps []struct {
			Kind, Target, Case string
		} `json:"steps"`
	}
	if err = json.Unmarshal(merged, &got); err != nil {
		t.Fatal(err)
	}
	var order []string
	for _, st := range got.Steps {
		order = append(order, st.Kind+":"+st.Target+st.Case)
	}
	want := []string{"goto:", "click:Login", "verify:form shown", "verify:logo shown", "click:Send", "verify:welcome"}
	if !reflect.DeepEqual(order, want) || !reflect.DeepEqual(dropped, []string{"orphan"}) {
		t.Fatalf("merged %v dropped %v", order, dropped)
	}
}

func TestBuildStepView(t *testing.T) {
	take := json.RawMessage(`{"steps":[{"kind":"goto","url":"/paper"},{"kind":"note","text":"x"},
		{"kind":"click","target":"Buy","label":"Buy the book"},{"kind":"verify","case":"cart has 1","expected":"1"},
		{"kind":"shot"},{"kind":"click","target":"Pay"},{"kind":"verify","case":"paid"}]}`)
	views := evidence.BuildStepView(take, nil)
	if len(views) != 3 || views[0].Label != "goto /paper" || views[1].Label != "Buy the book" || len(views[1].Checks) != 1 ||
		views[1].Checks[0].Pass != nil || views[2].Ran {
		t.Fatalf("take only: %+v", views)
	}
	step3, step6 := 3, 6
	run := &evidence.Run{
		Checks:   []evidence.Check{{Label: "cart has 1", Pass: true, Step: &step3}, {Label: "paid", Pass: false, Step: &step6}},
		Failures: []evidence.Failure{{Step: 5, Error: "button gone"}},
		ShotIDs:  []string{"a1"},
		Timeline: []evidence.TimelineEntry{{Step: 0, StartMS: 0, EndMS: 2400, WaitMS: 2000}, {Step: 2, StartMS: 2400, EndMS: 3000},
			{Step: 3, StartMS: 3000, EndMS: 3500}},
	}
	views = evidence.BuildStepView(take, run)
	if *views[1].Checks[0].Pass != true || *views[2].Checks[0].Pass != false || views[2].Error != "button gone" {
		t.Fatalf("checks by step: %+v", views)
	}
	if !views[2].Ran || *views[1].StartMS != 2400 || *views[1].EndMS != 3500 || views[0].WaitCutMS != 2000 ||
		len(views[1].ShotArtifactIDs) != 1 || views[2].StartMS != nil {
		t.Fatalf("timeline and shots: %+v", views)
	}
	// Older runs: checks by order of verify steps; a failure stops the steps after it.
	old := &evidence.Run{Checks: []evidence.Check{{Label: "cart has 1", Pass: false}}, Failures: []evidence.Failure{{Step: 3}}}
	views = evidence.BuildStepView(take, old)
	if *views[1].Checks[0].Pass != false || views[2].Ran || !views[1].Ran {
		t.Fatalf("order fallback: %+v", views)
	}
}

// The replay goes on after a failed step: checks it measured further on keep their verdict and their
// steps count as ran.
func TestBuildStepViewRanPastFailure(t *testing.T) {
	take := json.RawMessage(`{"steps":[{"kind":"goto","url":"/paper"},{"kind":"click","target":"Login"},
		{"kind":"verify","case":"card"},{"kind":"goto","url":"/callback"},{"kind":"verify","case":"back"},
		{"kind":"goto","url":"/auth-main"},{"kind":"click","target":"Menu"},{"kind":"verify","case":"no email button"},
		{"kind":"click","target":"Settings"}]}`)
	run := &evidence.Run{
		Checks: []evidence.Check{{Label: "card", Measured: true}, {Label: "back", Measured: true},
			{Label: "no email button", Pass: true, Measured: true}},
		Failures: []evidence.Failure{{Step: 1, Error: "timeout"}},
	}
	views := evidence.BuildStepView(take, run)
	if len(views) != 6 || views[1].Error != "timeout" {
		t.Fatalf("views: %+v", views)
	}
	for i, want := range []bool{true, true, true, true, true, false} {
		if views[i].Ran != want {
			t.Fatalf("view %d ran=%v, want %v: %+v", i, views[i].Ran, want, views)
		}
	}
	if c := views[4].Checks[0]; c.Pass == nil || !*c.Pass || !c.Measured {
		t.Fatalf("measured pass after the failure: %+v", c)
	}
	// A timeline entry past the last check also counts as reached.
	run.Timeline = []evidence.TimelineEntry{{Step: 8, StartMS: 9000, EndMS: 9500}}
	if views = evidence.BuildStepView(take, run); !views[5].Ran {
		t.Fatalf("timeline reach: %+v", views)
	}
}

func TestGroupFindings(t *testing.T) {
	take := json.RawMessage(`{"steps":[{"kind":"goto","url":"/"},{"kind":"click","target":"A"},{"kind":"verify","case":"x"},
		{"kind":"click","target":"B"}]}`)
	got := evidence.GroupFindings(take, []evidence.Finding{
		{Step: 1, Kind: "console", Text: "boom", Count: 2}, {Step: 2, Kind: "console", Text: "boom ", Count: 1},
		{Step: 3, Kind: "console", Text: "boom", Count: 3}, {Step: 3, Kind: "network", URL: "/x", Status: 500},
	})
	if len(got) != 2 || got[0].Count != 6 || !reflect.DeepEqual(got[0].Steps, []int{1, 2}) || got[1].Count != 1 {
		t.Fatalf("findings: %+v", got)
	}
}

func TestPresets(t *testing.T) {
	if p := evidence.PresetFromCron("30 7 * * 1-5"); p == nil || p.Days != evidence.PresetWeekdays || p.Time != "07:30" {
		t.Fatalf("weekdays: %+v", p)
	}
	if p := evidence.PresetFromCron("0 3 1 * *"); p != nil {
		t.Fatalf("monthly has no preset: %+v", p)
	}
	if cron, err := evidence.CronFromPreset(evidence.Preset{Days: evidence.PresetMondays, Time: "06:05"}); err != nil || cron != "5 6 * * 1" {
		t.Fatalf("mondays: %q %v", cron, err)
	}
	if _, err := evidence.CronFromPreset(evidence.Preset{Days: evidence.PresetDaily, Time: "24:00"}); err == nil {
		t.Fatal("24:00 accepted")
	}
}
