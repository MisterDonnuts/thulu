package hostrun

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

func TestTaskWorktreeStartsFromAnyOriginBranch(t *testing.T) {
	for _, k := range []string{"GIT_AUTHOR_NAME", "GIT_COMMITTER_NAME"} {
		t.Setenv(k, "t")
	}
	for _, k := range []string{"GIT_AUTHOR_EMAIL", "GIT_COMMITTER_EMAIL"} {
		t.Setenv(k, "t@t")
	}
	ctx := context.Background()
	tmp := t.TempDir()
	remote, repo, other := filepath.Join(tmp, "remote.git"), filepath.Join(tmp, "repo"), filepath.Join(tmp, "other")
	gitIn(t, tmp, "init", "-q", "--bare", "-b", "main", remote)
	gitIn(t, tmp, "clone", "-q", remote, other)
	gitIn(t, other, "commit", "-q", "--allow-empty", "-m", "root")
	gitIn(t, other, "push", "-q", "origin", "HEAD:main")
	gitIn(t, tmp, "clone", "-q", "--single-branch", "--branch", "main", remote, repo)

	gitIn(t, other, "switch", "-q", "-c", "release/1.3")
	if err := os.WriteFile(filepath.Join(other, "line.txt"), []byte("1.3\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	gitIn(t, other, "add", "-A")
	gitIn(t, other, "commit", "-q", "-m", "line")
	gitIn(t, other, "push", "-q", "origin", "release/1.3")

	wt, ro := filepath.Join(tmp, "wt"), filepath.Join(tmp, "ro")
	if _, err := ensureTaskWorktree(ctx, repo, wt, "task-1", "release/1.3"); err != nil {
		t.Fatal(err)
	}
	if err := readOnlyWorktree(ctx, repo, ro, "task-2", "release/1.3"); err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{wt, ro} {
		if _, err := os.Stat(filepath.Join(dir, "line.txt")); err != nil {
			t.Errorf("%s did not start from release/1.3: %v", filepath.Base(dir), err)
		}
	}

	_, err := ensureTaskWorktree(ctx, repo, filepath.Join(tmp, "wt3"), "task-3", "release/9")
	if apperr.Code(err) != "hostrun.errors.base_branch_missing" {
		t.Errorf("missing branch: %v", err)
	}
	if refExists(ctx, repo, "refs/heads/task-3") {
		t.Error("a failed start left the task's branch behind")
	}
}
