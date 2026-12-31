package task

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/project"
	"github.com/MisterDonnuts/thulu/internal/testgit"
)

func TestBaseBranch_StoredPerProjectAndSharedWithSubtasks(t *testing.T) {
	store := newTestStore(t)
	ctx := t.Context()
	parent := &Task{WorkspaceID: testWS, Title: "hotfix", BaseBranches: map[string]string{"p1": "release/1.3", "p2": "develop"}}
	if err := store.Create(ctx, parent); err != nil {
		t.Fatal(err)
	}
	child := &Task{WorkspaceID: testWS, Title: "part", ParentID: parent.ID}
	if err := store.Create(ctx, child); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{parent.ID, child.ID} {
		for pid, want := range map[string]string{"p1": "release/1.3", "p2": "develop", "p3": ""} {
			if got, err := store.BaseBranch(ctx, pid, id); err != nil || got != want {
				t.Errorf("%s in %s = %q, %v; want %q", id, pid, got, err, want)
			}
		}
	}
	if got, err := store.BaseBranch(ctx, "p1", "gone"); err != nil || got != "" {
		t.Errorf("a deleted task = %q, %v", got, err)
	}

	title := "renamed"
	if _, err := store.Update(ctx, parent.ID, Patch{Title: &title}); err != nil {
		t.Fatal(err)
	}
	row, err := store.GetRow(ctx, parent.ID)
	if err != nil || row.BaseBranches["p1"] != "release/1.3" {
		t.Errorf("an unrelated edit lost the bases: %v, %v", row.BaseBranches, err)
	}
	if _, err := store.Update(ctx, parent.ID, Patch{BaseBranches: map[string]string{}}); err != nil {
		t.Fatal(err)
	}
	if got, _ := store.BaseBranch(ctx, "p1", child.ID); got != "" {
		t.Errorf("after clearing = %q", got)
	}
}

func TestBaseBranch_RunDoesNotStartWithoutTheChosenBranch(t *testing.T) {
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
	projects.WithTaskBases(store.BaseBranch)
	ctx := t.Context()
	proj, err := projects.Create(ctx, "conduit", testgit.BareRepo(t), project.CreateOpts{WorkspaceID: testWS})
	if err != nil {
		t.Fatal(err)
	}
	d := NewDispatcher(store, nil, projects, nil, nil)
	stage := Stage("in_progress")

	bad := &Task{WorkspaceID: testWS, Title: "t", Stage: stage, ProjectIDs: []string{proj.ID},
		BaseBranches: map[string]string{proj.ID: "release/9"}}
	if err := store.Create(ctx, bad); err != nil {
		t.Fatal(err)
	}
	bad = d.ensureWorktrees(ctx, bad)
	err = d.missingChosenBase(ctx, bad, stage)
	if apperr.Code(err) != "task.errors.base_branch_not_ready" || !strings.Contains(err.Error(), "release/9") {
		t.Errorf("missing branch: %v", err)
	}

	good := &Task{WorkspaceID: testWS, Title: "t", Stage: stage, ProjectIDs: []string{proj.ID}}
	if err := store.Create(ctx, good); err != nil {
		t.Fatal(err)
	}
	good = d.ensureWorktrees(ctx, good)
	if err := d.missingChosenBase(ctx, good, stage); err != nil || good.WorktreePaths[proj.ID] == "" {
		t.Errorf("default branch: %v, worktrees %v", err, good.WorktreePaths)
	}
}
