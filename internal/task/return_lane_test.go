package task

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	stagepkg "github.com/MisterDonnuts/thulu/internal/stage"
	"github.com/MisterDonnuts/thulu/internal/types"
)

// A v2 board: development, then three control columns, then a person.
func laneBoard() stagepkg.Registry {
	return stagepkg.NewSnapshot([]types.StageInfo{
		{ID: "backlog", Label: "Backlog", Position: 10, Initial: true},
		{ID: "spec", Label: "Spec", Position: 20, AutoAdvance: true, AgentVerdict: true},
		{ID: "dev", Label: "Dev", Position: 30, AutoAdvance: true, AgentVerdict: true, WipGroup: types.WipGroupWork},
		{ID: "review", Label: "Review", Position: 40, AutoAdvance: true, AgentVerdict: true, Recheck: true},
		{ID: "evidence", Label: "Evidence", Position: 50, AutoAdvance: true, AgentVerdict: true, Recheck: true},
		{ID: "ready", Label: "Ready", Position: 60, AutoAdvance: true, AgentVerdict: true, Recheck: true},
		{ID: "human", Label: "Human", Position: 70, WipGroup: types.WipGroupReview},
		{ID: "done", Label: "Done", Position: 80, Terminal: true},
	})
}

// finished records a run's end the way postStageRun does, with the heads it left.
func finished(t *testing.T, store *Store, tk *Task, stage Stage, instance, tree string, extra map[string]any) {
	t.Helper()
	payload := map[string]any{"instance_id": instance, "agent": "a-" + string(stage), "stage": string(stage), "exit": 0}
	if tree != "" {
		payload["heads"] = map[string]RepoHead{"p1": {Commit: "c-" + tree, Tree: tree}}
	}
	for k, v := range extra {
		payload[k] = v
	}
	if err := store.RecordEvent(t.Context(), tk.ID, EventAgentRunFinished, instance, "agent:a", "", payload); err != nil {
		t.Fatal(err)
	}
	// LatestHeads and LastStagePass order by created_at.
	time.Sleep(15 * time.Millisecond)
}

func laneMove(t *testing.T, store *Store, tk *Task, to Stage) *Task {
	t.Helper()
	got, err := store.UpdateIfStage(t.Context(), tk.ID, tk.Stage, Patch{Stage: &to})
	if err != nil {
		t.Fatalf("move %s → %s: %v", tk.Stage, to, err)
	}
	return got
}

// evidence sent the task to dev with a return lane, the way applyKickBackVerdict does.
func laneFromEvidence(t *testing.T, d *Dispatcher, store *Store) *Task {
	t.Helper()
	tk := createIn(t, store, "evidence", "")
	finished(t, store, tk, "evidence", "ev-1", "A", nil)
	if !d.OpenReturnLane(t.Context(), tk, "evidence", "dev", "agent:evidence", "TC-3 fails") {
		t.Fatal("lane not opened")
	}
	tk = laneMove(t, store, tk, "dev")
	d.HandleStageEntered(t.Context(), tk, "evidence")
	if l := store.GetReturnLane(t.Context(), tk.ID); l == nil || l.ReturnTo != "evidence" || l.Base["p1"] != "c-A" {
		t.Fatalf("lane = %+v, want back to evidence from c-A", l)
	}
	return tk
}

func TestReturnLaneJumpsBackAfterASmallFix(t *testing.T) {
	d, store := newStageTestDispatcher(t, laneBoard())
	tk := laneFromEvidence(t, d, store)
	finished(t, store, tk, "dev", "dev-1", "B", map[string]any{"return_lines": 12})

	d.autoAdvanceStage(t.Context(), rowOf(t, store, tk.ID), tk.ID, "dev", auditedRun{Instance: "dev-1", Agent: "dev"})

	if got := rowOf(t, store, tk.ID); got.Stage != "evidence" {
		t.Fatalf("stage = %q, want evidence", got.Stage)
	}
	ev := eventsOf(t, store, tk.ID, EventStageEntered)
	last := ev[len(ev)-1]
	if last["via"] != ViaReturnLane || !slices.Contains(asStrings(last["passed"]), "review") {
		t.Errorf("stage_entered = %v, want via return_lane passing review", last)
	}
	if store.GetReturnLane(t.Context(), tk.ID) != nil {
		t.Error("the lane outlived its jump")
	}
}

func TestReturnLaneWalksWhenTheFixIsTooBig(t *testing.T) {
	d, store := newStageTestDispatcher(t, laneBoard())
	tk := laneFromEvidence(t, d, store)
	finished(t, store, tk, "dev", "dev-1", "B", map[string]any{"return_lines": 300})

	d.autoAdvanceStage(t.Context(), rowOf(t, store, tk.ID), tk.ID, "dev", auditedRun{Instance: "dev-1"})

	if got := rowOf(t, store, tk.ID); got.Stage != "review" {
		t.Fatalf("stage = %q, want review: 300 lines is past the default 80", got.Stage)
	}
	if c := lastCommentBefore(t, store, tk.ID, "300"); c == "" {
		t.Error("no note says why the task walks")
	}
}

func TestReturnLaneWalksWhenTheAgentSaysItGrew(t *testing.T) {
	d, store := newStageTestDispatcher(t, laneBoard())
	tk := laneFromEvidence(t, d, store)
	finished(t, store, tk, "dev", "dev-1", "B", map[string]any{"return_lines": 5})
	out := t.TempDir()
	verdict := "---\nverdict: continue\nscope: grew\n---\nTouched the session store too.\n"
	if err := os.WriteFile(filepath.Join(out, "verdict.md"), []byte(verdict), 0o600); err != nil {
		t.Fatal(err)
	}

	d.autoAdvanceStage(t.Context(), rowOf(t, store, tk.ID), tk.ID, "dev", auditedRun{Instance: "dev-1", OutputDir: out})

	if got := rowOf(t, store, tk.ID); got.Stage != "review" {
		t.Fatalf("stage = %q, want review after scope: grew", got.Stage)
	}
}

func TestReturnLaneWalksWhenTheFixCannotBeMeasured(t *testing.T) {
	d, store := newStageTestDispatcher(t, laneBoard())
	tk := laneFromEvidence(t, d, store)
	// A runner from before heads: the run's end says nothing about its diff.
	finished(t, store, tk, "dev", "dev-1", "", nil)

	d.autoAdvanceStage(t.Context(), rowOf(t, store, tk.ID), tk.ID, "dev", auditedRun{Instance: "dev-1"})

	if got := rowOf(t, store, tk.ID); got.Stage != "review" {
		t.Fatalf("stage = %q, want review when the diff is unknown", got.Stage)
	}
}

func TestReturnLaneDropsWhenThePersonMovesTheTaskElsewhere(t *testing.T) {
	d, store := newStageTestDispatcher(t, laneBoard())
	tk := laneFromEvidence(t, d, store)
	tk = laneMove(t, store, tk, "spec")
	d.HandleStageEntered(t.Context(), tk, "dev")
	if store.GetReturnLane(t.Context(), tk.ID) != nil {
		t.Fatal("a lane for dev survived a move to spec")
	}
}

func TestRecheckBeforeLeavingTheControlColumns(t *testing.T) {
	d, store := newStageTestDispatcher(t, laneBoard())
	ctx := t.Context()
	tk := createIn(t, store, "ready", "")
	// Review saw A; dev then changed the code (B) and went straight back to evidence.
	finished(t, store, tk, "review", "rv-1", "A", nil)
	finished(t, store, tk, "dev", "dev-1", "B", nil)
	finished(t, store, tk, "evidence", "ev-1", "B", nil)
	finished(t, store, tk, "ready", "rd-1", "B", nil)

	d.autoAdvanceStage(ctx, rowOf(t, store, tk.ID), tk.ID, "ready", auditedRun{Instance: "rd-1"})
	got := rowOf(t, store, tk.ID)
	if got.Stage != "review" {
		t.Fatalf("stage = %q, want review: it never saw B", got.Stage)
	}
	l := store.GetReturnLane(ctx, tk.ID)
	if l == nil || !l.Recheck || l.ReturnTo != "human" {
		t.Fatalf("lane = %+v, want a recheck back to human", l)
	}
	ev := eventsOf(t, store, tk.ID, EventStageEntered)
	if last := ev[len(ev)-1]; last["via"] != ViaRecheck {
		t.Errorf("stage_entered = %v, want via recheck", last)
	}

	// Review looks at B and says continue: back to where the task was going.
	finished(t, store, tk, "review", "rv-2", "B", nil)
	d.autoAdvanceStage(ctx, got, tk.ID, "review", auditedRun{Instance: "rv-2"})
	if got := rowOf(t, store, tk.ID); got.Stage != "human" {
		t.Fatalf("stage = %q, want human once every control column saw B", got.Stage)
	}
	// The task never stood in human and nothing was fixed: the note says the check passed, not
	// that a small fix goes back.
	var keys []string
	for _, c := range commentsOfTask(t, store, tk.ID) {
		keys = append(keys, c.Key)
	}
	if !slices.Contains(keys, "task.comments.recheck_passed") || slices.Contains(keys, "task.comments.return_lane_back") {
		t.Errorf("notes = %v, want recheck_passed and no return_lane_back", keys)
	}
}

func TestRecheckLetsTheSameTreeThrough(t *testing.T) {
	d, store := newStageTestDispatcher(t, laneBoard())
	tk := createIn(t, store, "ready", "")
	// A squash: new commit, same tree.
	payload := func(commit string) map[string]any {
		return map[string]any{"heads": map[string]RepoHead{"p1": {Commit: commit, Tree: "T"}}}
	}
	finished(t, store, tk, "review", "rv-1", "", payload("c1"))
	finished(t, store, tk, "evidence", "ev-1", "", payload("c1"))
	finished(t, store, tk, "ready", "rd-1", "", payload("c2"))

	d.autoAdvanceStage(t.Context(), rowOf(t, store, tk.ID), tk.ID, "ready", auditedRun{Instance: "rd-1"})
	if got := rowOf(t, store, tk.ID); got.Stage != "human" {
		t.Fatalf("stage = %q, want human: same tree is the same code", got.Stage)
	}
}

func TestRecheckDoesNothingWithoutHeads(t *testing.T) {
	d, store := newStageTestDispatcher(t, laneBoard())
	tk := createIn(t, store, "ready", "")
	finished(t, store, tk, "review", "rv-1", "", nil)
	finished(t, store, tk, "ready", "rd-1", "", nil)

	d.autoAdvanceStage(t.Context(), rowOf(t, store, tk.ID), tk.ID, "ready", auditedRun{Instance: "rd-1"})
	if got := rowOf(t, store, tk.ID); got.Stage != "human" {
		t.Fatalf("stage = %q, want human: nothing to compare must not loop", got.Stage)
	}
}

func TestLastStagePassCarriesTheVerdict(t *testing.T) {
	_, store := newStageTestDispatcher(t, laneBoard())
	tk := createIn(t, store, "review", "")
	finished(t, store, tk, "review", "rv-1", "A", nil)
	body := "---\nverdict: kick_back\nkick_back_to: dev\nheadline: M1 open\nnext: fix M1\n---\nbody\n"
	if _, err := store.AddReport(t.Context(), tk.ID, SourceAgent, "rv", ReportKindStageVerdict, "", body, "rv-1"); err != nil {
		t.Fatal(err)
	}
	pass, ok := store.LastStagePass(t.Context(), tk.ID, "review")
	if !ok || pass.Instance != "rv-1" || pass.Heads["p1"].Tree != "A" || pass.Verdict != verdictKickBack ||
		pass.Headline != "M1 open" || pass.Next != "fix M1" {
		t.Fatalf("pass = %+v", pass)
	}
	if _, ok := store.LastStagePass(t.Context(), tk.ID, "evidence"); ok {
		t.Error("a stage that never ran has a pass")
	}
}

func TestSameCode(t *testing.T) {
	h := func(c, tr string) map[string]RepoHead { return map[string]RepoHead{"p": {Commit: c, Tree: tr}} }
	cases := []struct {
		name        string
		seen, cur   map[string]RepoHead
		same, known bool
	}{
		{"same commit", h("a", ""), h("a", ""), true, true},
		{"same tree", h("a", "t"), h("b", "t"), true, true},
		{"other tree", h("a", "t"), h("b", "u"), false, true},
		{"missing project", map[string]RepoHead{"q": {Commit: "a"}}, h("a", ""), false, true},
		{"nothing seen", nil, h("a", ""), false, false},
	}
	for _, c := range cases {
		if same, known := SameCode(c.seen, c.cur); same != c.same || known != c.known {
			t.Errorf("%s: same=%v known=%v", c.name, same, known)
		}
	}
}

func asStrings(v any) []string {
	var out []string
	if list, ok := v.([]any); ok {
		for _, x := range list {
			if s, ok := x.(string); ok {
				out = append(out, s)
			}
		}
	}
	return out
}

// The latest comment holding want; "" when none does.
func lastCommentBefore(t *testing.T, store *Store, taskID, want string) string {
	t.Helper()
	full, err := store.Get(context.Background(), taskID)
	if err != nil {
		t.Fatal(err)
	}
	for i := len(full.Comments) - 1; i >= 0; i-- {
		if strings.Contains(full.Comments[i].textFor("en"), want) {
			return full.Comments[i].Body
		}
	}
	return ""
}

func TestKickBackVerdictWithReturnHereOpensALane(t *testing.T) {
	d, store := newStageTestDispatcher(t, laneBoard())
	tk := createIn(t, store, "evidence", "")
	finished(t, store, tk, "evidence", "ev-1", "A", nil)
	v := stageVerdict{Verdict: verdictKickBack, KickBackTo: "dev", Return: "here", Source: verdictFromAgent, Agent: "ev",
		Reason: "qa_failed"}
	d.applyKickBackVerdict(t.Context(), rowOf(t, store, tk.ID), "evidence", v)

	if got := rowOf(t, store, tk.ID); got.Stage != "dev" {
		t.Fatalf("stage = %q, want dev", got.Stage)
	}
	l := store.GetReturnLane(t.Context(), tk.ID)
	if l == nil || l.SentTo != "dev" || l.ReturnTo != "evidence" || l.By != "agent:ev" || l.Base["p1"] != "c-A" {
		t.Fatalf("lane = %+v", l)
	}
	if c := lastCommentBefore(t, store, tk.ID, "straight back"); c == "" {
		t.Error("no note says the task comes back")
	}

	plain := createIn(t, store, "evidence", "")
	v.Return = ""
	d.applyKickBackVerdict(t.Context(), rowOf(t, store, plain.ID), "evidence", v)
	if store.GetReturnLane(t.Context(), plain.ID) != nil {
		t.Error("a send-back without return: here opened a lane")
	}
}
