package api

import (
	"encoding/json"
	"net/http"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/project"
	"github.com/MisterDonnuts/thulu/internal/task"
	"github.com/MisterDonnuts/thulu/internal/testgit"
)

func pushBase(t *testing.T, bare, branch string) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "src")
	for _, args := range [][]string{
		{"clone", "-q", bare, dir},
		{"-C", dir, "switch", "-q", "-c", branch},
		{"-C", dir, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "--allow-empty", "-m", branch},
		{"-C", dir, "push", "-q", "origin", branch},
	} {
		if out, err := exec.CommandContext(t.Context(), "git", args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
}

func decodeTask(t *testing.T, raw []byte) task.Task {
	t.Helper()
	var tk task.Task
	if err := json.Unmarshal(raw, &tk); err != nil {
		t.Fatalf("decode %s: %v", raw, err)
	}
	return tk
}

func TestTaskBaseBranches_OverTheAPI(t *testing.T) {
	srv, h := newIntegrationServer(t)
	token, ws := registerUserInWorkspace(t, h, "bases@example.com", "Bases", "SecurePassword1")
	mk := func(name string, branches ...string) *project.Project {
		bare := testgit.BareRepo(t)
		p, err := srv.projectStore.Create(t.Context(), name, bare, project.CreateOpts{WorkspaceID: ws})
		if err != nil {
			t.Fatal(err)
		}
		for _, b := range branches {
			pushBase(t, bare, b)
		}
		return p
	}
	a, b, other := mk("base-api", "release/1.3"), mk("base-web", "develop"), mk("base-other")

	w := postJSONAuth(t, h, "/tasks", token, map[string]any{"title": "hotfix", "project_ids": []string{a.ID, b.ID},
		"base_branches": map[string]string{a.ID: "release/1.3", b.ID: b.DefaultBranch}})
	if w.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", w.Code, w.Body.String())
	}
	tk := decodeTask(t, w.Body.Bytes())
	if len(tk.BaseBranches) != 1 || tk.BaseBranches[a.ID] != "release/1.3" {
		t.Fatalf("base_branches = %v, want only the one that differs from its project", tk.BaseBranches)
	}

	for name, c := range map[string]struct {
		bases map[string]string
		want  int
		says  string
	}{
		"missing branch":  {map[string]string{a.ID: "release/9"}, http.StatusBadRequest, "release/9"},
		"foreign project": {map[string]string{other.ID: "main"}, http.StatusBadRequest, other.ID},
		"not a ref":       {map[string]string{a.ID: "--upload-pack=x"}, http.StatusBadRequest, ""},
	} {
		body := map[string]any{"title": "bad " + name, "project_ids": []string{a.ID}, "base_branches": c.bases}
		if w := postJSONAuth(t, h, "/tasks", token, body); w.Code != c.want || !strings.Contains(w.Body.String(), c.says) {
			t.Errorf("create with %s = %d %s", name, w.Code, w.Body.String())
		}
		if w := patchJSONAuth(t, h, "/tasks/"+tk.ID, token, map[string]any{"base_branches": c.bases}); w.Code != c.want {
			t.Errorf("patch with %s = %d %s", name, w.Code, w.Body.String())
		}
	}
	if w := patchJSONAuth(t, h, "/tasks/"+tk.ID, token,
		map[string]any{"base_branches": map[string]string{a.ID: project.TaskBranchName(tk.ID)}}); w.Code != http.StatusBadRequest {
		t.Errorf("its own branch as base = %d", w.Code)
	}

	w = patchJSONAuth(t, h, "/tasks/"+tk.ID, token, map[string]any{"base_branches": map[string]string{b.ID: "develop"}})
	if got := decodeTask(t, w.Body.Bytes()).BaseBranches; w.Code != http.StatusOK || got[a.ID] != "release/1.3" || got[b.ID] != "develop" {
		t.Fatalf("patch one project = %d %v", w.Code, got)
	}
	clone := decodeTask(t, postJSONAuth(t, h, "/tasks/"+tk.ID+"/clone", token, nil).Body.Bytes())
	if clone.BaseBranches[a.ID] != "release/1.3" || clone.BaseBranches[b.ID] != "develop" {
		t.Errorf("clone bases = %v", clone.BaseBranches)
	}

	child := decodeTask(t, postJSONAuth(t, h, "/tasks/"+tk.ID+"/subtasks", token, map[string]any{"title": "part"}).Body.Bytes())
	copied := decodeTask(t, postJSONAuth(t, h, "/tasks/"+child.ID+"/clone", token, nil).Body.Bytes())
	if copied.ID == "" || copied.BaseBranches[a.ID] != "release/1.3" {
		t.Errorf("clone of a subtask lost its parent's bases: %v", copied.BaseBranches)
	}

	var brief strings.Builder
	srv.writeBriefRepos(t.Context(), &brief, &tk)
	if s := brief.String(); !strings.Contains(s, "**Default branch:** release/1.3") || strings.Count(s, "not from main") != 2 ||
		!strings.Contains(s, "git show origin/release/1.3:") {
		t.Errorf("brief repos:\n%s", s)
	}

	if _, err := srv.projectStore.CreateTaskWorktreeAuth(t.Context(), a.ID, tk.ID, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := srv.taskStore.Update(t.Context(), copied.ID, task.Patch{WorktreePaths: map[string]string{a.ID: "/w"}}); err != nil {
		t.Fatal(err)
	}
	srv.taskDispatcher = task.NewDispatcher(srv.taskStore, nil, srv.projectStore, nil, nil)
	if _, err := srv.savePatch(t.Context(), &copied, task.Patch{BaseBranches: map[string]string{}}); apperr.KindOf(err) != apperr.KindConflict {
		t.Errorf("a base saved after the branch was cut: %v", err)
	}
	w = patchJSONAuth(t, h, "/tasks/"+tk.ID, token, map[string]any{"base_branches": map[string]string{a.ID: ""}})
	if w.Code != http.StatusConflict {
		t.Errorf("change a base with code already there = %d %s", w.Code, w.Body.String())
	}
	w = patchJSONAuth(t, h, "/tasks/"+tk.ID, token, map[string]any{"base_branches": map[string]string{a.ID: "release/1.3", b.ID: ""}})
	if got := decodeTask(t, w.Body.Bytes()).BaseBranches; w.Code != http.StatusOK || len(got) != 1 {
		t.Errorf("the other project stays editable: %d %v", w.Code, got)
	}
	w = patchJSONAuth(t, h, "/tasks/"+clone.ID, token, map[string]any{"project_ids": []string{a.ID}})
	if got := decodeTask(t, w.Body.Bytes()).BaseBranches; w.Code != http.StatusOK || len(got) != 1 || got[a.ID] == "" {
		t.Errorf("unlinking a project keeps its base: %d %v", w.Code, got)
	}

	for _, w := range []int{
		postJSONAuth(t, h, "/tasks/"+tk.ID+"/subtasks", token,
			map[string]any{"title": "s", "base_branches": map[string]string{a.ID: "main"}}).Code,
		func() int {
			sub := decodeTask(t, postJSONAuth(t, h, "/tasks/"+tk.ID+"/subtasks", token, map[string]any{"title": "s"}).Body.Bytes())
			return patchJSONAuth(t, h, "/tasks/"+sub.ID, token, map[string]any{"base_branches": map[string]string{a.ID: "main"}}).Code
		}(),
	} {
		if w != http.StatusBadRequest {
			t.Errorf("a base on a subtask = %d, want 400", w)
		}
	}

	w = getJSON(t, h, "/projects/"+b.ID+"/branches?remote=1", token)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"develop"`) {
		t.Errorf("remote branches = %d %s", w.Code, w.Body.String())
	}
}

func TestPRMerge_FollowsTheTasksOwnBase(t *testing.T) {
	e := newMergeEnv(t)
	p := e.project(t, "app")
	pushBase(t, p.RepoURL, "release/1.3")
	const url = "https://github.com/acme/app/pull/21"
	tk := e.task(t, mtBoard, mtReview, map[string]string{p.ID: url})
	if _, err := e.srv.taskStore.Update(t.Context(), tk.ID, task.Patch{BaseBranches: map[string]string{p.ID: "release/1.3"}}); err != nil {
		t.Fatal(err)
	}

	e.deliver(t, mergedPayload(100, url, sha40('a'), p.DefaultBranch))
	if got := e.get(t, tk.ID); got.Stage != mtReview || got.MergeSHAs[p.ID] != "" {
		t.Fatalf("merged into the project's default: stage %s, shas %v", got.Stage, got.MergeSHAs)
	}
	for range 2 {
		e.deliver(t, mergedPayload(100, url, sha40('b'), "release/1.3"))
	}
	if got := e.get(t, tk.ID); got.Stage != mtRelease || got.MergeSHAs[p.ID] != sha40('b') {
		t.Errorf("merged into its base: stage %s, shas %v", got.Stage, got.MergeSHAs)
	}
	if n := e.notes(t, tk.ID, "api.merges.comments.not_in_default"); n != 1 {
		t.Errorf("notes that the default branch lacks the change = %d, want 1", n)
	}
}

func deleteBranch(t *testing.T, bare, branch string) {
	t.Helper()
	if out, err := exec.CommandContext(t.Context(), "git", "-C", bare, "branch", "-D", branch).CombinedOutput(); err != nil {
		t.Fatalf("delete %s: %v\n%s", branch, err, out)
	}
}

func TestPRMerge_StackedTaskFollowsTheDefaultOnceItsBaseIsGone(t *testing.T) {
	e := newMergeEnv(t)
	p := e.project(t, "app")
	pushBase(t, p.RepoURL, "release/1.3")
	const url = "https://github.com/acme/app/pull/22"
	tk := e.task(t, mtBoard, mtReview, map[string]string{p.ID: url})
	if _, err := e.srv.taskStore.Update(t.Context(), tk.ID, task.Patch{BaseBranches: map[string]string{p.ID: "release/1.3"}}); err != nil {
		t.Fatal(err)
	}

	e.deliver(t, mergedPayload(100, url, sha40('a'), p.DefaultBranch))
	if got := e.get(t, tk.ID); got.Stage != mtReview || got.BaseBranches[p.ID] == "" {
		t.Fatalf("base still on the remote: stage %s, bases %v", got.Stage, got.BaseBranches)
	}
	deleteBranch(t, p.RepoURL, "release/1.3")
	for range 2 {
		e.deliver(t, mergedPayload(100, url, sha40('b'), p.DefaultBranch))
	}
	got := e.get(t, tk.ID)
	if got.Stage != mtRelease || got.MergeSHAs[p.ID] != sha40('b') || len(got.BaseBranches) != 0 {
		t.Errorf("base gone: stage %s, shas %v, bases %v", got.Stage, got.MergeSHAs, got.BaseBranches)
	}
	if n := e.notes(t, tk.ID, "api.merges.comments.base_retired"); n != 1 {
		t.Errorf("notes that the base is gone = %d, want 1", n)
	}
}

func TestPush_StackedTaskRebasesOnTheDefaultOnceItsBaseLanded(t *testing.T) {
	srv, h := newIntegrationServer(t)
	_, ws := registerUserInWorkspace(t, h, "stacked@example.com", "Stacked", "SecurePassword1")
	bare := testgit.BareRepo(t)
	pushBase(t, bare, "feature/a")
	ctx := t.Context()
	p, err := srv.projectStore.Create(ctx, "stacked-app", bare, project.CreateOpts{WorkspaceID: ws})
	if err != nil {
		t.Fatal(err)
	}
	tk := &task.Task{Title: "b", WorkspaceID: ws, ProjectIDs: []string{p.ID}, BaseBranches: map[string]string{p.ID: "feature/a"}}
	if err := srv.taskStore.Create(ctx, tk); err != nil {
		t.Fatal(err)
	}
	wt, err := srv.projectStore.CreateTaskWorktreeAuth(ctx, p.ID, tk.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	run := func(dir string, args ...string) {
		t.Helper()
		full := append([]string{"-C", dir, "-c", "user.name=test", "-c", "user.email=test@example.com"}, args...)
		if out, err := exec.CommandContext(ctx, "git", full...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	run(wt.Path, "commit", "-q", "--allow-empty", "-m", "work")
	run(bare, "branch", "keep", "feature/a")
	deleteBranch(t, bare, "feature/a")
	if pushed, _, err := srv.pushTaskBranchForProject(ctx, tk, p.ID, false); err == nil || pushed {
		t.Fatalf("base deleted without landing: pushed %v, err %v", pushed, err)
	}
	run(bare, "update-ref", "refs/heads/"+p.DefaultBranch, "keep")
	if pushed, _, err := srv.pushTaskBranchForProject(ctx, tk, p.ID, false); err != nil || !pushed {
		t.Fatalf("base landed: pushed %v, err %v", pushed, err)
	}
	if got, err := srv.taskStore.Get(ctx, tk.ID); err != nil || len(got.BaseBranches) != 0 {
		t.Errorf("bases = %v, %v, want the project's default", got.BaseBranches, err)
	}
}

func TestTaskBase_UnlinkedRunnerProjectKeepsItsBase(t *testing.T) {
	srv, h := newIntegrationServer(t)
	_, ws := registerUserInWorkspace(t, h, "unlinked@example.com", "Unlinked", "SecurePassword1")
	p, err := srv.projectStore.CreateOnRunner(t.Context(), "mac-app", "", "rn1", project.CreateOpts{WorkspaceID: ws})
	if err != nil {
		t.Fatal(err)
	}
	bases := map[string]string{p.ID: "release/1.3"}
	started := &task.Task{ID: "t1", BranchName: "task-t1", ProjectIDs: []string{"other"}, BaseBranches: bases}
	if got := srv.keptBases(t.Context(), started, []string{"other"}); got[p.ID] != "release/1.3" {
		t.Errorf("the machine still has the branch, bases = %v", got)
	}
	fresh := &task.Task{ID: "t2", ProjectIDs: []string{p.ID}, BaseBranches: bases}
	if got := srv.keptBases(t.Context(), fresh, nil); len(got) != 0 {
		t.Errorf("no code anywhere, bases = %v", got)
	}
}
