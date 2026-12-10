package task

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/project"
)

func TestMarkCurrentRuns(t *testing.T) {
	cur := map[string]RepoHead{"p1": {Commit: "new", Tree: "t1"}}
	cases := []TestCase{{Runs: []TestCaseRun{
		{ID: "squashed", Heads: map[string]RepoHead{"p1": {Commit: "old", Tree: "t1"}}},
		{ID: "edited", Heads: map[string]RepoHead{"p1": {Commit: "old", Tree: "t0"}}},
		{ID: "legacy"},
		{ID: "no-tree", Heads: map[string]RepoHead{"p1": {Commit: "new"}}},
	}}}
	MarkCurrentRuns(cases, cur)
	want := map[string]string{"squashed": "true", "edited": "false", "legacy": "nil", "no-tree": "true"}
	for _, r := range cases[0].Runs {
		got := "nil"
		if r.Current != nil {
			got = map[bool]string{true: "true", false: "false"}[*r.Current]
		}
		if got != want[r.ID] {
			t.Errorf("run %s: current = %s, want %s", r.ID, got, want[r.ID])
		}
	}

	MarkCurrentRuns(cases, nil)
	if cases[0].Runs[0].Current != nil {
		t.Error("with the task's code unknown, a run's freshness must be unknown too")
	}
}

// A squash or a reworded commit gives the branch a new sha and the same tree: the case's run stays
// current. A real change to the code makes it stale.
func TestTestCaseRunStaysCurrentOnTheSameTree(t *testing.T) {
	r := newLockRig(t)
	ctx := t.Context()
	r.commit(t, map[string]string{"app.go": "package app\n"})
	addCases(t, r.store, r.tk.ID, TestCase{Title: "login"})

	heads := r.d.CodeHeads(ctx, r.tk)
	if heads[r.pid].Tree == "" || heads[r.pid].Commit == "" {
		t.Fatalf("CodeHeads = %+v, want the worktree's commit and tree", heads)
	}
	if _, _, err := r.store.RecordTestCaseRun(ctx, r.tk.ID, "TC-1",
		TestCaseRun{Verdict: TestCasePass, Author: "qa", Heads: heads}); err != nil {
		t.Fatalf("RecordTestCaseRun: %v", err)
	}
	current := func() *bool {
		t.Helper()
		got, err := r.store.Get(ctx, r.tk.ID)
		if err != nil {
			t.Fatal(err)
		}
		r.d.MarkCurrent(ctx, got)
		run := got.TestCases[0].Runs[0]
		if run.Heads[r.pid] != heads[r.pid] {
			t.Errorf("stored heads = %+v, want %+v", run.Heads, heads)
		}
		return run.Current
	}
	if c := current(); c == nil || !*c {
		t.Fatalf("current = %v right after the run, want true", c)
	}

	wg, err := r.projects.HostWorktreeGit(ctx, r.pid, r.tk.SandboxRootID())
	if err != nil {
		t.Fatal(err)
	}
	if out, err := wg.Exec.Output(wg.Dir, "commit", "--amend", "-m", "reworded"); err != nil {
		t.Fatalf("amend: %v %s", err, out)
	}
	if now := r.d.CodeHeads(ctx, r.tk)[r.pid]; now.Commit == heads[r.pid].Commit || now.Tree != heads[r.pid].Tree {
		t.Fatalf("amend gave %+v from %+v, want a new commit with the same tree", now, heads[r.pid])
	}
	if c := current(); c == nil || !*c {
		t.Errorf("current = %v after a reworded commit, want true", c)
	}

	r.commit(t, map[string]string{"app.go": "package app\n\nvar Limit = 3\n"})
	if c := current(); c == nil || *c {
		t.Errorf("current = %v after the code changed, want false", c)
	}
}

// A project on a runner's machine has no daemon worktree: its code is what the task's latest run
// reported, tree included.
func TestCodeHeadsReadsARunnerProjectFromTheLatestRun(t *testing.T) {
	db := newTaskDB(t)
	store, err := NewStore(db, filepath.Join(t.TempDir(), "att"))
	if err != nil {
		t.Fatal(err)
	}
	projects, err := project.NewStore(db, filepath.Join(t.TempDir(), "projects"))
	if err != nil {
		t.Fatal(err)
	}
	proj, err := projects.CreateOnRunner(t.Context(), "app", "", "runner1", project.CreateOpts{WorkspaceID: testWS})
	if err != nil {
		t.Fatal(err)
	}
	d := NewDispatcher(store, nil, projects, nil, nil)
	tk := &Task{WorkspaceID: testWS, Title: "on a machine", ProjectIDs: []string{proj.ID}}
	if err := store.Create(t.Context(), tk); err != nil {
		t.Fatal(err)
	}
	if got := d.CodeHeads(t.Context(), tk); got != nil {
		t.Fatalf("CodeHeads = %+v before any run, want nil", got)
	}
	want := RepoHead{Commit: strings.Repeat("a", 40), Tree: strings.Repeat("b", 40)}
	if err := store.RecordEvent(t.Context(), tk.ID, EventAgentRunFinished, "inst-1", "agent:dev", "",
		map[string]any{"instance_id": "inst-1", "stage": "in_progress", "heads": map[string]RepoHead{proj.ID: want}}); err != nil {
		t.Fatal(err)
	}
	if got := d.CodeHeads(t.Context(), tk); got[proj.ID] != want {
		t.Errorf("CodeHeads = %+v, want %+v from the latest run", got, want)
	}
}
