package project

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/testgit"
)

func pushFileTo(t *testing.T, bare, branch, file string) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "src")
	gitRunT(t, t.TempDir(), "clone", "-q", bare, dir)
	if gitRun(dir, "rev-parse", "--verify", "--quiet", "origin/"+branch) == nil {
		gitRunT(t, dir, "switch", "-q", branch)
	} else {
		gitRunT(t, dir, "switch", "-q", "-c", branch)
	}
	if err := os.WriteFile(filepath.Join(dir, file), []byte(branch+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	gitRunT(t, dir, "add", "-A")
	gitRunT(t, dir, "commit", "-q", "-m", file)
	gitRunT(t, dir, "push", "-q", "origin", branch)
}

func basesOf(bases map[string]string) TaskBaseFunc {
	return func(_ context.Context, projectID, taskID string) (string, error) {
		return bases[projectID+"/"+taskID], nil
	}
}

func fileExists(dir, name string) bool {
	_, err := os.Stat(filepath.Join(dir, name))
	return err == nil
}

func TestTaskBase_EachProjectStartsFromItsOwnBranch(t *testing.T) {
	store := newTestStore(t)
	ctx := t.Context()
	bareA, bareB := testgit.BareRepo(t), testgit.BareRepo(t)
	a, err := store.Create(ctx, "BaseA", bareA, CreateOpts{WorkspaceID: testWS})
	if err != nil {
		t.Fatal(err)
	}
	b, err := store.Create(ctx, "BaseB", bareB, CreateOpts{WorkspaceID: testWS})
	if err != nil {
		t.Fatal(err)
	}
	pushFileTo(t, bareA, "release/1.3", "hotfix-line.txt")
	pushFileTo(t, bareB, "develop", "develop-line.txt")
	store.WithTaskBases(basesOf(map[string]string{a.ID + "/t1": "release/1.3", b.ID + "/t1": "develop"}))

	wa, err := store.CreateTaskWorktreeAuth(ctx, a.ID, "t1", "")
	if err != nil {
		t.Fatalf("project A: %v", err)
	}
	wb, err := store.CreateTaskWorktreeAuth(ctx, b.ID, "t1", "")
	if err != nil {
		t.Fatalf("project B: %v", err)
	}
	if !fileExists(wa.Path, "hotfix-line.txt") || !fileExists(wb.Path, "develop-line.txt") {
		t.Error("a worktree did not start from the branch its project chose")
	}
	plain, err := store.CreateTaskWorktreeAuth(ctx, a.ID, "t2", "")
	if err != nil {
		t.Fatal(err)
	}
	if fileExists(plain.Path, "hotfix-line.txt") {
		t.Error("a task with no base of its own left the project's default")
	}
}

func TestTaskBase_ComparesAndRebasesOnTheChosenBranch(t *testing.T) {
	store := newTestStore(t)
	ctx := t.Context()
	bare := testgit.BareRepo(t)
	p, err := store.Create(ctx, "BaseCmp", bare, CreateOpts{WorkspaceID: testWS})
	if err != nil {
		t.Fatal(err)
	}
	pushFileTo(t, bare, "release/1.3", "line.txt")
	store.WithTaskBases(basesOf(map[string]string{p.ID + "/t1": "release/1.3"}))
	wt, err := store.CreateTaskWorktreeAuth(ctx, p.ID, "t1", "")
	if err != nil {
		t.Fatal(err)
	}
	if ahead, err := store.BranchHasCommitsAhead(ctx, p.ID, "t1"); err != nil || ahead {
		t.Fatalf("untouched branch: ahead=%v err=%v", ahead, err)
	}
	if err := os.WriteFile(filepath.Join(wt.Path, "fix.txt"), []byte("fix\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := store.CommitWorktree(ctx, p.ID, "t1", "fix"); err != nil {
		t.Fatal(err)
	}
	if ahead, err := store.BranchHasCommitsAhead(ctx, p.ID, "t1"); err != nil || !ahead {
		t.Fatalf("after a commit: ahead=%v err=%v", ahead, err)
	}
	diff, err := store.WorktreeBranchDiff(ctx, p.ID, "t1")
	if err != nil {
		t.Fatal(err)
	}
	if len(diff.Files) != 1 || diff.Files[0].Path != "fix.txt" {
		t.Errorf("diff = %+v, want only fix.txt", diff.Files)
	}

	pushFileTo(t, bare, "release/1.3", "later.txt")
	w, err := store.HostWorktreeGit(ctx, p.ID, "t1")
	if err != nil {
		t.Fatal(err)
	}
	st, err := w.Status("")
	if err != nil {
		t.Fatal(err)
	}
	if st.Base != "origin/release/1.3" || st.Ahead != 1 || st.Behind == 0 {
		t.Errorf("status = %+v", st)
	}
	if _, err := w.Push(""); err != nil {
		t.Fatalf("push: %v", err)
	}
	if !fileExists(wt.Path, "later.txt") {
		t.Error("the push did not rebase onto the chosen branch")
	}
}

func TestTaskBase_MissingBranchFailsWithItsName(t *testing.T) {
	store := newTestStore(t)
	ctx := t.Context()
	p, err := store.Create(ctx, "BaseGone", testgit.BareRepo(t), CreateOpts{WorkspaceID: testWS})
	if err != nil {
		t.Fatal(err)
	}
	store.WithTaskBases(basesOf(map[string]string{p.ID + "/t1": "release/9"}))
	_, err = store.CreateTaskWorktreeAuth(ctx, p.ID, "t1", "")
	if apperr.Code(err) != "project.errors.base_branch_unfetched" {
		t.Fatalf("err = %v", err)
	}
	if store.HasTaskBranch(ctx, p.ID, "t1") {
		t.Error("a failed start left the task's branch behind")
	}
}

func TestTaskBase_AnOldCopyDoesNotStandInForTheChosenBranch(t *testing.T) {
	store := newTestStore(t)
	ctx := t.Context()
	bare := testgit.BareRepo(t)
	pushFileTo(t, bare, "release/1.3", "a.txt")
	p, err := store.Create(ctx, "BaseStale", bare, CreateOpts{WorkspaceID: testWS})
	if err != nil {
		t.Fatal(err)
	}
	store.WithTaskBases(basesOf(map[string]string{p.ID + "/t1": "release/1.3"}))
	if err := store.CheckBaseBranch(ctx, p.ID, "release/1.3", ""); err != nil {
		t.Fatal(err)
	}
	if !hasCommit(p.Path, "origin/release/1.3") {
		t.Fatal("choosing the branch did not bring it into the clone")
	}
	if gone, err := store.BranchGone(ctx, p.ID, "release/1.3", ""); gone || err != nil {
		t.Fatalf("gone = %v, %v while the remote has it", gone, err)
	}
	if landed, err := store.BranchLanded(ctx, p.ID, "release/1.3", ""); landed || err != nil {
		t.Fatalf("landed = %v, %v before any merge", landed, err)
	}

	if err := bareGit(bare).Run(bare, "update-ref", "refs/heads/"+p.DefaultBranch, "release/1.3"); err != nil {
		t.Fatal(err)
	}
	if err := bareGit(bare).Run(bare, "branch", "-D", "release/1.3"); err != nil {
		t.Fatal(err)
	}
	if gone, err := store.BranchGone(ctx, p.ID, "release/1.3", ""); !gone || err != nil {
		t.Errorf("gone = %v, %v after the delete", gone, err)
	}
	if landed, err := store.BranchLanded(ctx, p.ID, "release/1.3", ""); !landed || err != nil {
		t.Errorf("landed = %v, %v after the merge", landed, err)
	}
	if _, err := store.CreateTaskWorktreeAuth(ctx, p.ID, "t1", ""); apperr.Code(err) != "project.errors.base_branch_unfetched" {
		t.Errorf("started from the old copy: %v", err)
	}
	if err := gitRun(p.Path, "remote", "set-url", "origin", bare+"-offline"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.BranchGone(ctx, p.ID, "release/1.3", ""); err == nil {
		t.Error("a remote that does not answer was taken for a deleted branch")
	}
}

func TestTaskBase_ReadFailureNeverFallsBackToTheDefault(t *testing.T) {
	store := newTestStore(t)
	ctx := t.Context()
	p, err := store.Create(ctx, "BaseErr", testgit.BareRepo(t), CreateOpts{WorkspaceID: testWS})
	if err != nil {
		t.Fatal(err)
	}
	boom := errors.New("db down")
	store.WithTaskBases(func(context.Context, string, string) (string, error) { return "", boom })
	if _, err := store.CreateTaskWorktreeAuth(ctx, p.ID, "t1", ""); !errors.Is(err, boom) {
		t.Fatalf("err = %v, want the read failure", err)
	}
}

func TestCheckBaseBranch(t *testing.T) {
	store := newTestStore(t)
	ctx := t.Context()
	bare := testgit.BareRepo(t)
	p, err := store.Create(ctx, "BaseCheck", bare, CreateOpts{WorkspaceID: testWS})
	if err != nil {
		t.Fatal(err)
	}
	pushFileTo(t, bare, "release/1.3", "a.txt")
	pushFileTo(t, bare, "task-abc", "b.txt")

	if err := store.CheckBaseBranch(ctx, p.ID, "release/1.3", ""); err != nil {
		t.Errorf("a branch pushed after the clone: %v", err)
	}
	if err := store.CheckBaseBranch(ctx, p.ID, "task-abc", ""); err != nil {
		t.Errorf("another task's pushed branch: %v", err)
	}
	for _, bad := range []string{"nope", "1.3", "octopus-result-abc", "-x", "a..b"} {
		if err := store.CheckBaseBranch(ctx, p.ID, bad, ""); apperr.KindOf(err) != apperr.KindInvalid {
			t.Errorf("%q: err = %v, want invalid", bad, err)
		}
	}
	names, err := store.RemoteBranches(ctx, p.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(names, "release/1.3") || !slices.Contains(names, "main") || slices.Contains(names, "task-abc") {
		t.Errorf("branches = %v", names)
	}

	if err := os.RemoveAll(bare); err != nil {
		t.Fatal(err)
	}
	if err := store.CheckBaseBranch(ctx, p.ID, "main", ""); err != nil {
		t.Errorf("remote gone, branch known: %v", err)
	}
	if err := store.CheckBaseBranch(ctx, p.ID, "release/1.4", ""); apperr.KindOf(err) != apperr.KindUnavailable {
		t.Errorf("remote gone, branch unknown: %v", err)
	}
}
