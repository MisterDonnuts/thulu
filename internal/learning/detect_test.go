package learning

import (
	"slices"
	"strings"
	"testing"
	"time"
)

var t0 = time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)

func types(list []Signal) []SignalType {
	out := make([]SignalType, 0, len(list))
	for i := range list {
		out = append(out, list[i].Type)
	}
	return out
}

func run(steps ...Step) Run {
	for i := range steps {
		steps[i].Turn = i + 1
	}
	return Run{SessionID: "s1", Agent: "dev", Stage: "doing", ProjectID: "p1", Started: t0, Finished: t0.Add(time.Hour), Steps: steps}
}

func TestDetect_ErrorFixRepeatAndFailedEdit(t *testing.T) {
	f := &Facts{WorkspaceID: "w", TaskID: "t", Runs: []Run{run(
		Step{Tool: "Bash", Input: "npx jest", IsError: true, Result: "heap out of memory"},
		Step{Tool: "Read", Input: "package.json"},
		Step{Tool: "Bash", Input: "npx jest --maxWorkers=2"},
		Step{Tool: "Bash", Input: "make lint", IsError: true},
		Step{Tool: "Bash", Input: "make lint", IsError: true},
		Step{Tool: "Bash", Input: "make lint", IsError: true},
		Step{Tool: "Edit", Input: "src/a.ts", IsError: true, Result: "old_string not found"},
	)}}
	got := Detect(f)
	if want := []SignalType{SignalErrorFix, SignalErrorRepeat, SignalEditFailed}; !slices.Equal(types(got), want) {
		t.Fatalf("types = %v, want %v", types(got), want)
	}
	fix := got[0]
	if fix.Evidence.Input != "npx jest" || fix.Evidence.Fix != "npx jest --maxWorkers=2" || fix.Evidence.Error != "heap out of memory" {
		t.Fatalf("fix evidence = %+v", fix.Evidence)
	}
	if fix.WorkspaceID != "w" || fix.TaskID != "t" || fix.Weight != 3 || fix.Turn != 3 || fix.Fingerprint == "" {
		t.Fatalf("fix = %+v", fix)
	}
	if got[1].Evidence.Count != 3 {
		t.Fatalf("repeat count = %d", got[1].Evidence.Count)
	}
}

func TestDetect_AFixAfterTheWindowIsNoFix(t *testing.T) {
	steps := []Step{{Tool: "Bash", Input: "go test ./...", IsError: true}}
	for range fixWindow {
		steps = append(steps, Step{Tool: "Read", Input: "x.go"})
	}
	steps = append(steps, Step{Tool: "Bash", Input: "go test ./..."})
	if got := errorFixes(&Facts{Runs: []Run{run(steps...)}}); len(got) != 0 {
		t.Fatalf("got %v", types(got))
	}
}

func TestDetect_PeopleAndGates(t *testing.T) {
	f := &Facts{
		Questions:   []Answered{{ID: "q1", Agent: "dev", Question: "Which DB for tests?", Answer: "the docker one on 5433", At: t0}},
		Corrections: []Correction{{Ref: "c1", Text: "Never edit generated files", At: t0}},
		Kickbacks: []Kickback{
			{From: "review", To: "doing", Via: "verdict", Note: "missing migration", At: t0, NextPassed: true},
			{From: "review", To: "doing", Via: "verdict", Note: "still failing", At: t0},
		},
	}
	if got, want := types(Detect(f)), []SignalType{SignalQuestion, SignalHumanCorrection, SignalGateKickback}; !slices.Equal(got, want) {
		t.Fatalf("types = %v, want %v", got, want)
	}
}

func TestDetect_OutliersNeedABaselineOfTenRuns(t *testing.T) {
	r := run(Step{Tool: "Read", Input: "a"}, Step{Tool: "Read", Input: "b"}, Step{Tool: "Grep", Input: "c"}, Step{Tool: "Edit", Input: "a"})
	r.CostUSD = 5
	f := &Facts{Runs: []Run{r}, Baselines: map[string]Baseline{BaselineKey("dev", "doing"): {Runs: 9, P90Cost: 1, P90Explore: 1}}}
	if got := Detect(f); len(got) != 0 {
		t.Fatalf("9 runs of baseline flagged %v", types(got))
	}
	f.Baselines[BaselineKey("dev", "doing")] = Baseline{Runs: 10, P90Cost: 1, P90Explore: 1}
	got := Detect(f)
	if want := []SignalType{SignalLongExploration, SignalCostOutlier}; !slices.Equal(types(got), want) {
		t.Fatalf("types = %v", types(got))
	}
	if got[0].Evidence.Count != 3 || !slices.Equal(got[0].Evidence.Files, []string{"a", "b", "c"}) {
		t.Fatalf("exploration = %+v", got[0].Evidence)
	}
}

func TestDetect_UnusedKnowledgeOnlyWhenNotLoaded(t *testing.T) {
	f := &Facts{
		Runs: []Run{run(Step{Tool: "Bash", Input: "npx jest", IsError: true}, Step{Tool: "Bash", Input: "npx jest --maxWorkers=2"})},
		Known: []Known{
			{Where: "project_doc:p1/testing", Description: "How to run jest here", Text: "Always pass --maxWorkers=2 to npx jest"},
			{Where: "skill:deploy", Description: "Deploying", Text: "kubectl rollout"},
		},
	}
	got := Detect(f)
	if want := []SignalType{SignalErrorFix, SignalUnusedKnowledge}; !slices.Equal(types(got), want) {
		t.Fatalf("types = %v", types(got))
	}
	if got[1].Evidence.Where != "project_doc:p1/testing" {
		t.Fatalf("where = %q", got[1].Evidence.Where)
	}
	f.Known[0].Loaded = true
	if got := Detect(f); len(got) != 1 {
		t.Fatalf("loaded knowledge still flagged: %v", types(got))
	}
}

func TestDetect_SinceLeavesOutWhatAnEarlierReviewRead(t *testing.T) {
	f := &Facts{
		Questions: []Answered{{ID: "old", Question: "a", At: t0}, {ID: "new", Question: "b", At: t0.Add(2 * time.Hour)}},
		Since:     t0.Add(time.Hour),
	}
	got := Detect(f)
	if len(got) != 1 || got[0].Evidence.Ref != "new" {
		t.Fatalf("got %+v", got)
	}
}

func TestTrigger_MarksAlwaysReviewAndWeighLessWhenTheRunWasSentBack(t *testing.T) {
	marks := []Signal{{Type: SignalMark, Stage: "doing", At: t0}}
	f := &Facts{Kickbacks: []Kickback{{From: "doing", At: t0.Add(time.Minute)}}}
	if got := WeighMarks(f, marks); got[0].Weight != weakMarkWeight {
		t.Fatalf("weight = %d", got[0].Weight)
	}
	if got := WeighMarks(&Facts{}, marks); got[0].Weight != Weights[SignalMark] {
		t.Fatalf("weight = %d", got[0].Weight)
	}
	if !ShouldReview([]Signal{{Type: SignalMark, Weight: 1}}, 3) {
		t.Fatal("a mark did not trigger")
	}
	if ShouldReview([]Signal{{Type: SignalEditFailed, Weight: 1}, {Type: SignalCostOutlier, Weight: 1}}, 3) {
		t.Fatal("score 2 triggered at threshold 3")
	}
	if !ShouldReview([]Signal{{Type: SignalErrorFix, Weight: 3}}, 3) {
		t.Fatal("score 3 did not trigger")
	}
}

func TestTerms_DropCommonWordsAndKeepFlags(t *testing.T) {
	got := Terms("Run the tests with npx jest --maxWorkers=2, the default fails.")
	for _, w := range []string{"npx", "jest", "maxworkers", "default", "fails", "tests"} {
		if !slices.Contains(got, w) {
			t.Fatalf("%q missing from %v", w, got)
		}
	}
	if slices.Contains(got, "the") || slices.Contains(got, "run") {
		t.Fatalf("common words kept: %v", got)
	}
	if !strings.Contains(strings.Join(got, " "), "jest") {
		t.Fatal("jest missing")
	}
}

func TestDetect_RunnerCutsWeighMoreWhenTheyRepeat(t *testing.T) {
	f := &Facts{WorkspaceID: "w", TaskID: "t", Cuts: []Cut{
		{Agent: "reviewer", Stage: "review", Reason: "memory_limit", Detail: "node ×16 4.1 GB", At: t0},
		{Agent: "dev", Stage: "doing", Reason: "deadline", At: t0.Add(time.Minute)},
		{Agent: "reviewer", Stage: "review", Reason: "memory_limit", Detail: "node ×14 4.2 GB", At: t0.Add(time.Hour)},
	}}
	got := Detect(f)
	if want := []SignalType{SignalRunnerCut, SignalRunnerCut}; !slices.Equal(types(got), want) {
		t.Fatalf("types = %v, want %v", types(got), want)
	}
	twice, once := got[0], got[1]
	if twice.Agent != "reviewer" || twice.Evidence.Count != 2 || twice.Weight != 4 ||
		twice.Evidence.Text != "node ×14 4.2 GB" || !twice.At.Equal(t0.Add(time.Hour)) {
		t.Errorf("repeated cut = %+v, want reviewer cut twice, weight 4, the last detail", twice)
	}
	if once.Weight != 2 || once.Evidence.Ref != "deadline" || once.Fingerprint == twice.Fingerprint {
		t.Errorf("single cut = %+v, want weight 2 and its own fingerprint", once)
	}
	if ShouldReview(got[1:], 3) {
		t.Error("one cut alone reached the curator")
	}
	if !ShouldReview(got[:1], 3) {
		t.Error("a repeated cut did not reach the curator")
	}
}
