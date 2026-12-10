package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/project"
	"github.com/MisterDonnuts/thulu/internal/task"
)

type diffResp struct {
	Projects []struct {
		ProjectID string `json:"project_id"`
		Name      string `json:"name"`
		Base      struct{ Branch, SHA string }
		Head      struct {
			Branch string  `json:"branch"`
			SHA    string  `json:"sha"`
			At     *string `json:"at"`
		}
		From *struct {
			ApprovalID string `json:"approval_id"`
			SHA        string `json:"sha"`
		} `json:"from"`
		FromMissing bool `json:"from_missing"`
		FromRebased bool `json:"from_rebased"`
		Commits     int  `json:"commits"`
		Added       int  `json:"added"`
		Error       *struct {
			Error string `json:"error"`
			Code  string `json:"code"`
		} `json:"error"`
		Files []map[string]any `json:"files"`
	} `json:"projects"`
	Mine *struct {
		ApprovalID string `json:"approval_id"`
		Files      int    `json:"files"`
		Rebased    bool   `json:"rebased"`
	} `json:"mine"`
}

// diffRig: a task in the caller's workspace with one project whose task branch has a commit.
type diffRig struct {
	t      *testing.T
	srv    *Server
	h      http.Handler
	token  string
	email  string
	projID string
	taskID string
	wt     string
}

func newDiffRig(t *testing.T, email string) *diffRig {
	t.Helper()
	srv, h := newIntegrationServer(t)
	token, _ := mintWorkspaceUserAs(t, srv, email, "Ana", auth.RoleOwner)
	r := &diffRig{t: t, srv: srv, h: h, token: token, email: email}
	r.projID = createProject(t, h, token, "diff-"+strings.Split(email, "@")[0])
	r.taskID = r.newTask("diff task", r.projID)
	r.wt = r.worktree(r.projID, r.taskID)
	r.commitFile(r.wt, "src/new.txt", "hello\n", "add new")
	return r
}

func (r *diffRig) newTask(title string, projects ...string) string {
	r.t.Helper()
	w := postJSONAuth(r.t, r.h, "/tasks", r.token, map[string]any{"title": title, "project_ids": projects})
	if w.Code != http.StatusCreated {
		r.t.Fatalf("create task = %d: %s", w.Code, w.Body.String())
	}
	var tk map[string]any
	_ = json.NewDecoder(w.Body).Decode(&tk)
	id, _ := tk["id"].(string)
	return id
}

func (r *diffRig) worktree(projID, taskID string) string {
	r.t.Helper()
	path, _, err := r.srv.projectStore.CreateTaskWorktree(r.t.Context(), projID, taskID)
	if err != nil {
		r.t.Fatalf("CreateTaskWorktree: %v", err)
	}
	return path
}

func (r *diffRig) commitFile(dir, name, content, msg string) string {
	r.t.Helper()
	p := filepath.Join(dir, name)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		r.t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
		r.t.Fatal(err)
	}
	r.git(dir, "add", "-A")
	r.git(dir, "commit", "-q", "-m", msg)
	return strings.TrimSpace(r.git(dir, "rev-parse", "HEAD"))
}

func (r *diffRig) git(dir string, args ...string) string {
	r.t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1",
		"GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@x", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@x")
	out, err := cmd.CombinedOutput()
	if err != nil {
		r.t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return string(out)
}

func (r *diffRig) get(path, etag string) *httptest.ResponseRecorder {
	r.t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	req.Header.Set("Authorization", "Bearer "+r.token)
	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}
	w := httptest.NewRecorder()
	r.h.ServeHTTP(w, req)
	return w
}

func (r *diffRig) diff(query string) diffResp {
	r.t.Helper()
	w := r.get("/tasks/"+r.taskID+"/diff"+query, "")
	if w.Code != http.StatusOK {
		r.t.Fatalf("GET diff%s = %d: %s", query, w.Code, w.Body.String())
	}
	var out diffResp
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		r.t.Fatal(err)
	}
	return out
}

func (r *diffRig) approve(taskID, ref string) string {
	r.t.Helper()
	a := &task.Approval{TaskID: taskID, Label: "Push y PR"}
	if err := r.srv.taskStore.AddApproval(r.t.Context(), a); err != nil {
		r.t.Fatal(err)
	}
	if _, err := r.srv.taskStore.SetApprovalStatus(r.t.Context(), a.ID, task.ApprovalApproved, r.email, "", ref); err != nil {
		r.t.Fatal(err)
	}
	return a.ID
}

func TestTaskDiff_ShapesQueryErrorsAndETag(t *testing.T) {
	t.Parallel()
	r := newDiffRig(t, "diff-shapes@test.com")

	full := r.diff("")
	if len(full.Projects) != 1 {
		t.Fatalf("projects = %+v", full.Projects)
	}
	p := full.Projects[0]
	if p.Error != nil || p.Head.Branch != "task-"+r.taskID || len(p.Head.SHA) != 40 || p.Base.Branch == "" || p.Commits != 1 {
		t.Errorf("project = %+v", p)
	}
	if len(p.Files) != 1 || p.Files[0]["path"] != "src/new.txt" || p.Files[0]["status"] != "A" {
		t.Fatalf("files = %+v", p.Files)
	}
	if patch, _ := p.Files[0]["patch"].(string); !strings.Contains(patch, "+hello") {
		t.Errorf("patch = %q", patch)
	}

	w := r.get("/tasks/"+r.taskID+"/diff?stat=1", "")
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"mine":null`) {
		t.Errorf("stat = %d %s", w.Code, w.Body.String())
	}
	stat := r.diff("?stat=1")
	if _, has := stat.Projects[0].Files[0]["patch"]; has {
		t.Error("stat mode sent a patch")
	}
	if _, has := stat.Projects[0].Files[0]["shown_lines"]; has {
		t.Error("stat mode sent shown_lines")
	}

	for q, want := range map[string]int{
		"?project=nope":                           http.StatusBadRequest,
		"?path=src/new.txt":                       http.StatusBadRequest,
		"?stat=1&project=" + r.projID + "&path=a": http.StatusBadRequest,
		"?stat=2": http.StatusBadRequest,
		"?project=" + r.projID + "&path=README.md": http.StatusNotFound,
		"?from=ap_nope": http.StatusNotFound,
	} {
		if got := r.get("/tasks/"+r.taskID+"/diff"+q, "").Code; got != want {
			t.Errorf("GET diff%s = %d, want %d", q, got, want)
		}
	}
	one := r.diff("?project=" + r.projID + "&path=src/new.txt")
	if len(one.Projects) != 1 || len(one.Projects[0].Files) != 1 {
		t.Errorf("path = %+v", one.Projects)
	}

	first := r.get("/tasks/"+r.taskID+"/diff", "")
	etag := first.Header().Get("ETag")
	if etag == "" || !strings.HasPrefix(etag, `W/"d1-`) || first.Header().Get("Cache-Control") != "private, no-cache" {
		t.Fatalf("headers = %v", first.Header())
	}
	if again := r.get("/tasks/"+r.taskID+"/diff", etag); again.Code != http.StatusNotModified || again.Body.Len() != 0 {
		t.Errorf("If-None-Match = %d %q", again.Code, again.Body.String())
	}
	r.commitFile(r.wt, "src/more.txt", "more\n", "more")
	after := r.get("/tasks/"+r.taskID+"/diff", etag)
	if after.Code != http.StatusOK || after.Header().Get("ETag") == etag {
		t.Errorf("after a commit = %d etag %s", after.Code, after.Header().Get("ETag"))
	}
}

func TestTaskDiff_FromApprovalAndMine(t *testing.T) {
	t.Parallel()
	r := newDiffRig(t, "diff-from@test.com")
	approvedAt := strings.TrimSpace(r.git(r.wt, "rev-parse", "HEAD"))
	aid := r.approve(r.taskID, r.projID+"@"+approvedAt)
	r.commitFile(r.wt, "src/after.txt", "after\n", "after approval")

	d := r.diff("?from=" + aid)
	p := d.Projects[0]
	if p.From == nil || p.From.ApprovalID != aid || p.From.SHA != approvedAt || p.FromMissing || p.FromRebased {
		t.Errorf("from = %+v missing %v", p.From, p.FromMissing)
	}
	if len(p.Files) != 1 || p.Files[0]["path"] != "src/after.txt" {
		t.Errorf("files since the approval = %+v", p.Files)
	}

	// An approval whose ref does not name this project: the whole branch, with from_missing.
	other := r.approve(r.taskID, "someotherproject@"+approvedAt)
	if m := r.diff("?from=" + other).Projects[0]; !m.FromMissing || m.From != nil || len(m.Files) != 2 {
		t.Errorf("missing ref = %+v", m)
	}

	// Another task's approval is not a from of this one.
	otherTask := r.newTask("other")
	foreign := r.approve(otherTask, r.projID+"@"+approvedAt)
	if got := r.get("/tasks/"+r.taskID+"/diff?from="+foreign, "").Code; got != http.StatusNotFound {
		t.Errorf("another task's approval = %d", got)
	}

	// mine: the caller's latest approval with a ref for this project ("other" is later but lacks it,
	// so it counts nothing and the first one is not it either: mine picks the latest).
	mineAt := strings.TrimSpace(r.git(r.wt, "rev-parse", "HEAD~1"))
	latest := r.approve(r.taskID, r.projID+"@"+mineAt)
	stat := r.diff("?stat=1")
	if stat.Mine == nil || stat.Mine.ApprovalID != latest || stat.Mine.Files != 1 || stat.Mine.Rebased {
		t.Errorf("mine = %+v", stat.Mine)
	}
	if m := r.diff("?from=mine").Projects[0]; m.From == nil || m.From.ApprovalID != latest {
		t.Errorf("from=mine = %+v", m.From)
	}
}

func TestTaskDiff_PerProjectErrorAndSubtask(t *testing.T) {
	t.Parallel()
	r := newDiffRig(t, "diff-multi@test.com")
	second := createProject(t, r.h, r.token, "diff-second")
	multi := r.newTask("two projects", r.projID, second)
	wt := r.worktree(r.projID, multi)
	r.commitFile(wt, "a.spec.ts", "test\n", "tests")
	blob := strings.TrimSpace(r.git(wt, "rev-parse", "HEAD:a.spec.ts"))
	if err := r.srv.taskStore.PutLockedFile(t.Context(), task.LockedFile{
		TaskID: multi, ProjectID: r.projID, Path: "a.spec.ts", BlobSHA: blob, Stage: "tests",
	}); err != nil {
		t.Fatal(err)
	}

	r.taskID = multi
	d := r.diff("")
	if len(d.Projects) != 2 || d.Projects[0].ProjectID != r.projID || d.Projects[1].ProjectID != second {
		t.Fatalf("projects = %+v", d.Projects)
	}
	if d.Projects[0].Error != nil || len(d.Projects[0].Files) != 1 {
		t.Errorf("first project = %+v", d.Projects[0])
	}
	e := d.Projects[1].Error
	if e == nil || e.Code != "api.diff.errors.branch_missing" || !strings.Contains(e.Error, "diff-second") {
		t.Errorf("second project error = %+v", e)
	}
	if d.Projects[1].Head.Branch != "task-"+multi {
		t.Errorf("an errored project lost its branch name: %+v", d.Projects[1].Head)
	}

	// A subtask reads its parent's branch and the parent's locks.
	w := postJSONAuth(t, r.h, "/tasks/"+multi+"/subtasks", r.token, map[string]any{"title": "slice"})
	if w.Code != http.StatusCreated {
		t.Fatalf("subtask = %d: %s", w.Code, w.Body.String())
	}
	var sub map[string]any
	_ = json.NewDecoder(w.Body).Decode(&sub)
	r.taskID, _ = sub["id"].(string)
	sd := r.diff("?stat=1")
	if len(sd.Projects) == 0 || sd.Projects[0].Head.Branch != "task-"+multi {
		t.Fatalf("subtask projects = %+v", sd.Projects)
	}
	f := sd.Projects[0].Files[0]
	if f["path"] != "a.spec.ts" || f["locked"] != true || f["locked_stage"] != "tests" || f["locked_changed"] != false {
		t.Errorf("subtask file = %+v", f)
	}
}

func TestTaskDiff_AnotherWorkspaceSeesNothing(t *testing.T) {
	t.Parallel()
	r := newDiffRig(t, "diff-ws@test.com")
	outsider, _ := mintWorkspaceUserAs(t, r.srv, "diff-outsider@test.com", "Eve", auth.RoleViewer)
	req := httptest.NewRequest(http.MethodGet, "/tasks/"+r.taskID+"/diff", nil)
	req.Header.Set("Authorization", "Bearer "+outsider)
	w := httptest.NewRecorder()
	r.h.ServeHTTP(w, req)
	if w.Code != http.StatusNotFound {
		t.Errorf("another workspace = %d, want 404", w.Code)
	}
}

func TestParseApprovalRef(t *testing.T) {
	got := parseApprovalRef("p1@abc1234, p2@def5678,broken,@x,p3@")
	if len(got) != 2 || got["p1"] != "abc1234" || got["p2"] != "def5678" {
		t.Errorf("parseApprovalRef = %v", got)
	}
}

func TestTaskDiffCacheEvictsByBytes(t *testing.T) {
	c := newTaskDiffCache(2000)
	big := func(n int) project.TaskDiff {
		return project.TaskDiff{Files: []project.TaskDiffFile{{Path: "f", Patch: strings.Repeat("x", n)}}}
	}
	c.put("a", big(400))
	c.put("b", big(400))
	if _, ok := c.get("a"); !ok {
		t.Fatal("a evicted too early")
	}
	c.put("c", big(400)) // over 2000: evicts the least recent, b
	if _, ok := c.get("b"); ok {
		t.Error("b should have been evicted")
	}
	if _, ok := c.get("a"); !ok {
		t.Error("a (recently read) was evicted")
	}
}
