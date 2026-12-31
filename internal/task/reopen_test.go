package task

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/project"
	"github.com/MisterDonnuts/thulu/internal/testgit"
)

type reopenRig struct {
	d     *Dispatcher
	store *Store
	proj  *project.Project
	bare  string
}

func newReopenRig(t *testing.T) reopenRig {
	t.Helper()
	t.Setenv("OCTOPUS_GIT_ALLOW_LOCAL_REMOTES", "1")
	db := newTaskDB(t)
	store, err := NewStore(db, filepath.Join(t.TempDir(), "att"))
	if err != nil {
		t.Fatal(err)
	}
	projects, err := project.NewStore(db, filepath.Join(t.TempDir(), "projects"))
	if err != nil {
		t.Fatal(err)
	}
	bare := testgit.BareRepo(t)
	proj, err := projects.Create(t.Context(), "app", bare, project.CreateOpts{WorkspaceID: testWS})
	if err != nil {
		t.Fatal(err)
	}
	return reopenRig{d: NewDispatcher(store, nil, projects, nil, nil), store: store, proj: proj, bare: bare}
}

func (r reopenRig) enter(t *testing.T, id string, stage Stage) *Task {
	t.Helper()
	prev, err := r.store.Get(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	r.d.HandleStageEntered(t.Context(), moveTo(t, r.store, id, stage), prev.Stage)
	got, err := r.store.Get(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func (r reopenRig) git(t *testing.T, dir string, args ...string) {
	t.Helper()
	full := append([]string{"-C", dir, "-c", "user.name=test", "-c", "user.email=test@example.com"}, args...)
	if out, err := exec.CommandContext(t.Context(), "git", full...).CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

func (r reopenRig) commitAndPush(t *testing.T, tk *Task, file string) {
	t.Helper()
	wt := tk.WorktreePaths[r.proj.ID]
	if err := os.WriteFile(filepath.Join(wt, file), []byte("x\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	r.git(t, wt, "add", "-A")
	r.git(t, wt, "commit", "-q", "-m", file)
	r.git(t, wt, "push", "-q", "origin", tk.BranchName)
}

func hasFile(tk *Task, projectID, name string) bool {
	_, err := os.Stat(filepath.Join(tk.WorktreePaths[projectID], name))
	return tk.WorktreePaths[projectID] != "" && err == nil
}

func TestReopenedTaskGetsItsCodeBack(t *testing.T) {
	r := newReopenRig(t)
	tk := &Task{WorkspaceID: testWS, Title: "t", ProjectIDs: []string{r.proj.ID}}
	if err := r.store.Create(t.Context(), tk); err != nil {
		t.Fatal(err)
	}
	child := &Task{WorkspaceID: testWS, Title: "part", ParentID: tk.ID, ProjectIDs: tk.ProjectIDs}
	if err := r.store.Create(t.Context(), child); err != nil {
		t.Fatal(err)
	}
	r.enter(t, tk.ID, "in_progress")
	if got := r.enter(t, child.ID, "in_progress"); !hasFile(got, r.proj.ID, "README.md") {
		t.Fatalf("no code on the first start: %v", got.WorktreePaths)
	}

	r.enter(t, child.ID, "done")
	r.enter(t, tk.ID, "done")
	for _, id := range []string{tk.ID, child.ID} {
		if got, err := r.store.Get(t.Context(), id); err != nil || len(got.WorktreePaths) != 0 {
			t.Errorf("done task still points at deleted code: %v, %v", got.WorktreePaths, err)
		}
	}
	if got := r.enter(t, child.ID, "in_progress"); !hasFile(got, r.proj.ID, "README.md") {
		t.Errorf("reopened subtask has no code at %v", got.WorktreePaths)
	}
	if got := r.enter(t, tk.ID, "in_progress"); !hasFile(got, r.proj.ID, "README.md") {
		t.Errorf("reopened task has no code at %v", got.WorktreePaths)
	}
}

func TestReconcileHealsDoneTasksWithoutTouchingTheirDate(t *testing.T) {
	r := newReopenRig(t)
	tk := &Task{WorkspaceID: testWS, Title: "t", Stage: "done", ProjectIDs: []string{r.proj.ID}}
	if err := r.store.Create(t.Context(), tk); err != nil {
		t.Fatal(err)
	}
	before, err := r.store.Update(t.Context(), tk.ID, Patch{WorktreePaths: map[string]string{r.proj.ID: "/data/projects/gone"}})
	if err != nil {
		t.Fatal(err)
	}
	before, err = r.store.Get(t.Context(), before.ID)
	if err != nil {
		t.Fatal(err)
	}
	r.d.ReconcileDone(t.Context())
	after, err := r.store.Get(t.Context(), tk.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(after.WorktreePaths) != 0 {
		t.Errorf("still points at %v", after.WorktreePaths)
	}
	if !after.UpdatedAt.Equal(before.UpdatedAt) {
		t.Errorf("a restart moved updated_at from %v to %v", before.UpdatedAt, after.UpdatedAt)
	}
}

func TestReopenedTaskContinuesFromItsPushedBranchUnlessItMerged(t *testing.T) {
	for name, merged := range map[string]bool{"open pull request": false, "merged": true} {
		t.Run(name, func(t *testing.T) {
			r := newReopenRig(t)
			tk := &Task{WorkspaceID: testWS, Title: "t", ProjectIDs: []string{r.proj.ID}}
			if err := r.store.Create(t.Context(), tk); err != nil {
				t.Fatal(err)
			}
			got := r.enter(t, tk.ID, "in_progress")
			r.commitAndPush(t, got, "work.txt")
			p := Patch{PRURLs: map[string]string{r.proj.ID: "https://github.com/acme/app/pull/1"}}
			if merged {
				p.MergeSHAs = map[string]string{r.proj.ID: "abc"}
			}
			if _, err := r.store.Update(t.Context(), tk.ID, p); err != nil {
				t.Fatal(err)
			}
			r.enter(t, tk.ID, "done")
			got = r.enter(t, tk.ID, "in_progress")
			if !hasFile(got, r.proj.ID, "README.md") || hasFile(got, r.proj.ID, "work.txt") == merged {
				t.Errorf("README %v, pushed work %v", hasFile(got, r.proj.ID, "README.md"), hasFile(got, r.proj.ID, "work.txt"))
			}
		})
	}
}

func TestReopenedTaskWaitsWhenItsPushedBranchCannotBeRead(t *testing.T) {
	r := newReopenRig(t)
	tk := &Task{WorkspaceID: testWS, Title: "t", ProjectIDs: []string{r.proj.ID}}
	if err := r.store.Create(t.Context(), tk); err != nil {
		t.Fatal(err)
	}
	r.commitAndPush(t, r.enter(t, tk.ID, "in_progress"), "work.txt")
	if _, err := r.store.Update(t.Context(), tk.ID, Patch{PRURLs: map[string]string{r.proj.ID: "https://github.com/acme/app/pull/1"}}); err != nil {
		t.Fatal(err)
	}
	r.enter(t, tk.ID, "done")
	if err := os.Rename(r.bare, r.bare+"-offline"); err != nil {
		t.Fatal(err)
	}
	if got := r.enter(t, tk.ID, "in_progress"); len(got.WorktreePaths) != 0 {
		t.Errorf("started over while the pull request's branch was out of reach: %v", got.WorktreePaths)
	}
	if err := os.Rename(r.bare+"-offline", r.bare); err != nil {
		t.Fatal(err)
	}
	r.enter(t, tk.ID, "backlog")
	if got := r.enter(t, tk.ID, "in_progress"); !hasFile(got, r.proj.ID, "work.txt") {
		t.Errorf("did not continue once the remote answered: %v", got.WorktreePaths)
	}
}
