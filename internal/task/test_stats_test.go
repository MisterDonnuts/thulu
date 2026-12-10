package task

import (
	"testing"
	"time"
)

func TestProjectTestStatsCountsATaskOnTwoProjectsOnce(t *testing.T) {
	s := newTestStore(t)
	ctx := t.Context()
	both := &Task{WorkspaceID: testWS, Title: "both", ProjectIDs: []string{"p1", "p2"}}
	other := &Task{WorkspaceID: testWS, Title: "other", ProjectIDs: []string{"p2"}}
	for _, tk := range []*Task{both, other} {
		if err := s.Create(ctx, tk); err != nil {
			t.Fatal(err)
		}
	}
	addCases(t, s, both.ID, TestCase{Title: "pay"}, TestCase{Title: "refund"})
	addCases(t, s, other.ID, TestCase{Title: "elsewhere"})
	for _, run := range []TestCaseRun{
		{Verdict: TestCaseFail, Observed: "button gone"},
		{Verdict: TestCaseFail, Observed: "still gone"},
	} {
		if _, _, err := s.RecordTestCaseRun(ctx, both.ID, "TC-1", run); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err := s.RecordTestCaseRun(ctx, both.ID, "TC-2", TestCaseRun{Verdict: TestCaseBlocked,
		Needs: []Need{{Kind: "account"}, {Kind: "account"}, {Kind: "environment"}}}); err != nil {
		t.Fatal(err)
	}
	st, err := s.ProjectTestStats(ctx, testWS, "p1", time.Now().Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if st.Cases != 2 || st.TasksWithTests != 1 || st.Runs != 3 || st.RunTasks != 1 || st.Stopped30d != 1 ||
		st.BlockedByKind["account"] != 1 || st.BlockedByKind["environment"] != 1 || st.BlockedRuns != 1 {
		t.Fatalf("p1 stats: %+v", st)
	}
	if st, _ = s.ProjectTestStats(ctx, testWS, "p2", time.Now().Add(-time.Hour)); st.Cases != 3 || st.TasksWithTests != 2 {
		t.Fatalf("p2 stats: %+v", st)
	}
	failing, err := s.ProjectFailingTestCases(ctx, testWS, "p1", 10)
	if err != nil || len(failing) != 2 || failing[1].Outcome != "fail" || len(failing[1].History) != 2 {
		t.Fatalf("failing: %+v %v", failing, err)
	}
	needs, err := s.ProjectAccountNeeds(ctx, testWS, "p1")
	if err != nil || len(needs) != 1 {
		t.Fatalf("account needs: %+v %v", needs, err)
	}
	shared, _, err := s.SharedTestProjects(ctx, testWS, "p1", 5)
	if err != nil || shared["p2"] != 1 {
		t.Fatalf("shared: %+v %v", shared, err)
	}
	ids, err := s.ProjectsWithTaskTests(ctx, testWS)
	if err != nil || len(ids) != 2 {
		t.Fatalf("projects with tests: %v %v", ids, err)
	}
}

// Runs from before rounds were stamped (round 0) are one round of their task, in the metric and in the
// task's row.
func TestProjectTestStatsCountsRoundZero(t *testing.T) {
	s := newTestStore(t)
	ctx := t.Context()
	tk := &Task{WorkspaceID: testWS, Title: "old runs", ProjectIDs: []string{"p1"}}
	if err := s.Create(ctx, tk); err != nil {
		t.Fatal(err)
	}
	addCases(t, s, tk.ID, TestCase{Title: "pay"}, TestCase{Title: "refund"})
	if _, _, err := s.RecordTestCaseRun(ctx, tk.ID, "TC-1", TestCaseRun{Verdict: TestCaseFail, Observed: "gone"}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.db.ExecContext(ctx, s.rb(`UPDATE test_case_runs SET round = 0 WHERE task_id = ?`), tk.ID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.RecordTestCaseRun(ctx, tk.ID, "TC-2", TestCaseRun{Verdict: TestCaseWaived, Note: "n/a"}); err != nil {
		t.Fatal(err)
	}
	st, err := s.ProjectTestStats(ctx, testWS, "p1", time.Now().Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if st.Rounds != 2 || st.RoundsWithFail != 1 || st.RoundTasks != 1 {
		t.Fatalf("rounds: %+v", st)
	}
	rows, err := s.ProjectTestRounds(ctx, testWS, "p1")
	if err != nil || len(rows) != 1 || len(rows[0].Rounds) != 2 {
		t.Fatalf("rows: %+v %v", rows, err)
	}
	if r := rows[0].Rounds; r[0].Round != 0 || r[0].Kind != "bad" || r[1].Kind != "none" {
		t.Fatalf("round kinds: %+v", r)
	}
}
