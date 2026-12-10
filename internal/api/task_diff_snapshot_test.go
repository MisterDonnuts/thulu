package api

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/project"
	"github.com/MisterDonnuts/thulu/internal/runner"
	"github.com/MisterDonnuts/thulu/internal/runner/hostrun"
	"github.com/MisterDonnuts/thulu/internal/task"
	"github.com/MisterDonnuts/thulu/internal/types"
)

// snapRig: a task on a project whose code lives on a registered runner, so the Cambios tab answers
// from snapshots.
type snapRig struct {
	*diffRig
	ws   string
	rs   *runner.Store
	reg  *runner.RegisterResponse
	proj *project.Project
}

func newSnapRig(t *testing.T, email string) *snapRig {
	t.Helper()
	srv, h := newIntegrationServer(t)
	rs, err := runner.NewStore(srv.secretsStore.DB())
	if err != nil {
		t.Fatal(err)
	}
	srv.SetRunners(rs)
	token, ws := mintWorkspaceUserAs(t, srv, email, "Ana", auth.RoleOwner)
	ctx := t.Context()
	regTok, _, err := rs.CreateRegistration(ctx, ws, "ana-mac", "")
	if err != nil {
		t.Fatal(err)
	}
	reg, err := rs.Register(ctx, runner.RegisterRequest{Token: regTok})
	if err != nil {
		t.Fatal(err)
	}
	proj, err := srv.projectStore.CreateOnRunner(ctx, "mac-app", "", reg.RunnerID, project.CreateOpts{WorkspaceID: ws})
	if err != nil {
		t.Fatal(err)
	}
	r := &snapRig{diffRig: &diffRig{t: t, srv: srv, h: h, token: token, email: email, projID: proj.ID},
		ws: ws, rs: rs, reg: reg, proj: proj}
	r.taskID = r.newTask("on the mac", proj.ID)
	return r
}

func (r *snapRig) runnerAt(protocol int) {
	r.t.Helper()
	if _, err := r.rs.Authenticate(r.t.Context(), r.reg.Credential, "1.2.0", protocol); err != nil {
		r.t.Fatal(err)
	}
}

func (r *snapRig) save(from, head string, files ...project.TaskDiffFile) project.DiffSnapshotMeta {
	r.t.Helper()
	snap := project.DiffSnapshot{ProjectID: r.projID, Branch: "task-" + r.taskID, From: from, BaseBranch: "main",
		HeadSHA: head, BaseSHA: strings.Repeat("b", 40), Commits: 1, Files: files}
	for _, f := range files {
		snap.Added += f.Added
	}
	m, err := r.srv.projectStore.SaveDiffSnapshot(r.t.Context(), project.DiffSnapshotMeta{TaskID: r.taskID, JobID: "j1"}, snap)
	if err != nil {
		r.t.Fatal(err)
	}
	return m
}

type snapResp struct {
	Projects []struct {
		Error *struct {
			Error string `json:"error"`
			Code  string `json:"code"`
		} `json:"error"`
		Head struct {
			SHA string `json:"sha"`
		} `json:"head"`
		From *struct {
			SHA string `json:"sha"`
		} `json:"from"`
		FromMissing     bool             `json:"from_missing"`
		FromUnavailable bool             `json:"from_unavailable"`
		CanEditProject  bool             `json:"can_edit_project"`
		Runner          string           `json:"runner"`
		Snapshot        *json.RawMessage `json:"snapshot"`
		Files           []map[string]any `json:"files"`
	} `json:"projects"`
	Mine *struct {
		Files int `json:"files"`
	} `json:"mine"`
}

func (r *snapRig) snap(query, token string) snapResp {
	r.t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/tasks/"+r.taskID+"/diff"+query, nil)
	req.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	r.h.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		r.t.Fatalf("GET diff%s = %d: %s", query, w.Code, w.Body.String())
	}
	var out snapResp
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		r.t.Fatal(err)
	}
	if len(out.Projects) != 1 {
		r.t.Fatalf("projects = %s", w.Body.String())
	}
	return out
}

func snapErrCode(p snapResp) string {
	if e := p.Projects[0].Error; e != nil {
		return e.Code
	}
	return ""
}

// The states of a project whose code lives on a machine: off, no snapshot yet, a runner too old to
// send one, a snapshot, a snapshot older than the task's last run, a range with no snapshot and a
// file too big to keep.
func TestTaskDiff_SnapshotStates(t *testing.T) {
	t.Parallel()
	r := newSnapRig(t, "snap-states@test.com")
	viewer := reissueAs(t, r.token, auth.RoleViewer)

	r.runnerAt(2)
	old := r.snap("", r.token)
	if snapErrCode(old) != "api.diff.errors.runner_outdated" || old.Projects[0].Runner != "ana-mac" ||
		!strings.Contains(old.Projects[0].Error.Error, "ana-mac") {
		t.Errorf("a protocol-2 runner = %+v", old.Projects[0])
	}
	r.runnerAt(runner.ProtocolDiffSnapshot)
	if got := r.snap("", r.token); snapErrCode(got) != "api.diff.errors.snapshot_pending" || got.Projects[0].Snapshot != nil {
		t.Errorf("no snapshot yet = %+v", got.Projects[0])
	}

	head := strings.Repeat("a", 40)
	r.save("", head,
		project.TaskDiffFile{Path: "src/app.ts", Status: "M", Added: 2, Blob: "b1", Patch: "diff --git a/src/app.ts b/src/app.ts\n+x\n+y\n", ShownLines: 2},
		project.TaskDiffFile{Path: "big.json", Status: "A", Added: 30000, Blob: "b2", Truncated: true, Omitted: project.OmittedTooLarge})
	got := r.snap("", r.token)
	p := got.Projects[0]
	if p.Error != nil || p.Snapshot == nil || p.Head.SHA != head || len(p.Files) != 2 || !p.CanEditProject {
		t.Fatalf("snapshot = %+v", p)
	}
	var sv struct {
		At     time.Time `json:"at"`
		Commit string    `json:"commit"`
		Latest string    `json:"latest"`
	}
	if err := json.Unmarshal(*p.Snapshot, &sv); err != nil || sv.Commit != head || sv.At.IsZero() || sv.Latest != "" {
		t.Errorf("snapshot view = %s", *p.Snapshot)
	}
	if patch, _ := p.Files[0]["patch"].(string); !strings.Contains(patch, "+y") {
		t.Errorf("files = %+v", p.Files)
	}
	if got := r.snap("", viewer); got.Projects[0].CanEditProject {
		t.Error("a viewer may edit the project")
	}

	// File view: a whole patch is served; a file kept only on the machine says so.
	one := r.snap("?project="+r.projID+"&path=src/app.ts", r.token).Projects[0].Files
	if len(one) != 1 || one[0]["patch"] == nil {
		t.Errorf("path = %+v", one)
	}
	big := r.snap("?project="+r.projID+"&path=big.json", r.token).Projects[0].Files
	if len(big) != 1 || big[0]["omitted"] != project.OmittedOnMachine || big[0]["patch"] != nil {
		t.Errorf("a file too big = %+v", big)
	}
	if w := r.get("/tasks/"+r.taskID+"/diff?project="+r.projID+"&path=nope.ts", ""); w.Code != http.StatusNotFound {
		t.Errorf("a path outside the snapshot = %d", w.Code)
	}

	// The task's last run left another commit: the snapshot is older than the code.
	latest := strings.Repeat("c", 40)
	if err := r.srv.taskStore.RecordEvent(t.Context(), r.taskID, task.EventAgentRunFinished, "dev-1", "agent:dev", "",
		map[string]any{"stage": "in_progress", "heads": map[string]task.RepoHead{r.projID: {Commit: latest}}}); err != nil {
		t.Fatal(err)
	}
	stale := r.snap("", r.token).Projects[0]
	if err := json.Unmarshal(*stale.Snapshot, &sv); err != nil || sv.Latest != latest {
		t.Errorf("stale snapshot = %s", *stale.Snapshot)
	}

	// "Desde tu aprobación": the range's snapshot when the runner sent it, the whole branch and a
	// plain flag when it did not.
	approvedAt := strings.Repeat("d", 40)
	aid := r.approve(r.taskID, r.projID+"@"+approvedAt)
	missing := r.snap("?from="+aid, r.token).Projects[0]
	if !missing.FromMissing || !missing.FromUnavailable || missing.From != nil || len(missing.Files) != 2 {
		t.Errorf("a range without a snapshot = %+v", missing)
	}
	if mine := r.snap("?stat=1", r.token).Mine; mine != nil {
		t.Errorf("mine without its range's snapshot = %+v", mine)
	}
	r.save(approvedAt, head, project.TaskDiffFile{Path: "src/app.ts", Status: "M", Added: 2, Blob: "b1", Patch: "+x\n+y\n"})
	since := r.snap("?from="+aid, r.token).Projects[0]
	if since.FromMissing || since.From == nil || since.From.SHA != approvedAt || len(since.Files) != 1 {
		t.Errorf("a range with a snapshot = %+v", since)
	}
	if mine := r.snap("?stat=1", r.token).Mine; mine == nil || mine.Files != 1 {
		t.Errorf("mine = %+v", mine)
	}

	// Off: nothing shown, whatever was kept is gone, and turning it back on brings nothing back.
	if w := patchJSONAuth(t, r.h, "/projects/"+r.projID, r.token, map[string]any{"show_changes": false}); w.Code != http.StatusOK {
		t.Fatalf("turn off = %d: %s", w.Code, w.Body.String())
	}
	off := r.snap("", r.token)
	if snapErrCode(off) != "api.diff.errors.snapshots_off" || !strings.Contains(off.Projects[0].Error.Error, "mac-app") {
		t.Errorf("off = %+v", off.Projects[0])
	}
	if w := patchJSONAuth(t, r.h, "/projects/"+r.projID, r.token, map[string]any{"show_changes": true}); w.Code != http.StatusOK {
		t.Fatalf("turn on = %d", w.Code)
	}
	if got := r.snap("", r.token); snapErrCode(got) != "api.diff.errors.snapshot_pending" {
		t.Errorf("back on = %+v", got.Projects[0])
	}
}

// Only a person who may edit the project changes show_changes; a run's key never does.
func TestShowChangesNeedsAPersonWhoMayEditTheProject(t *testing.T) {
	t.Parallel()
	r := newSnapRig(t, "snap-perm@test.com")
	path := "/projects/" + r.projID
	dev := reissueAs(t, r.token, auth.RoleDeveloper)
	if w := patchJSONAuth(t, r.h, path, dev, map[string]any{"show_changes": false}); w.Code != http.StatusForbidden {
		t.Errorf("a developer = %d, want refused", w.Code)
	}
	runKey, _, err := r.srv.authStore.CreateRunScopedAPIKey(t.Context(),
		auth.RunScope{TaskID: r.taskID, Agent: "dev", Stage: "in_progress"}, r.ws, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if w := keyDo(t, r.h, http.MethodPatch, path, runKey, map[string]any{"show_changes": false}); w.Code != http.StatusForbidden {
		t.Errorf("a run key = %d: %s", w.Code, w.Body.String())
	}
	if got, _ := r.srv.projectStore.Get(t.Context(), r.projID); !got.ShowChanges {
		t.Error("show_changes changed")
	}
}

func gzBody(t *testing.T, v any) *bytes.Buffer {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	_, _ = zw.Write(raw)
	_ = zw.Close()
	return &buf
}

// The daemon keeps a snapshot only from the runner holding the job, for a project and range the job
// asked for, while show_changes is on.
func TestRunnerDiffUploadChecks(t *testing.T) {
	t.Parallel()
	r := newSnapRig(t, "snap-upload@test.com")
	ctx := t.Context()
	from := strings.Repeat("d", 40)
	job := &runner.Job{RunnerID: r.reg.RunnerID, WorkspaceID: r.ws, TaskID: r.taskID, ProjectID: r.projID,
		InstanceID: "dev-task-" + r.taskID + "-1", AgentName: "dev", Spec: runner.JobSpec{
			InstanceID: "dev-task-" + r.taskID + "-1", TaskID: r.taskID,
			Projects: []runner.JobProject{{ID: r.projID, Name: "mac-app", Branch: "task-" + r.taskID,
				DefaultBranch: "main", DiffSnapshot: true, DiffFrom: []string{from}}}}}
	if err := r.rs.Enqueue(ctx, job); err != nil {
		t.Fatal(err)
	}
	spec, err := r.rs.Claim(ctx, r.reg.RunnerID, runner.ProtocolVersion, []string{r.projID}, time.Minute)
	if err != nil || spec == nil {
		t.Fatalf("claim = %+v, %v", spec, err)
	}
	post := func(snap project.DiffSnapshot) int {
		req := httptest.NewRequest(http.MethodPost, "/runner/v1/jobs/"+spec.ID+"/diff", gzBody(t, snap))
		req.Header.Set("Authorization", "Bearer "+r.reg.Credential)
		req.Header.Set(runner.ProtocolHeader, "3")
		w := httptest.NewRecorder()
		r.h.ServeHTTP(w, req)
		return w.Code
	}
	good := project.DiffSnapshot{ProjectID: r.projID, Branch: "task-" + r.taskID, HeadSHA: strings.Repeat("a", 40),
		BaseSHA: strings.Repeat("b", 40), Files: []project.TaskDiffFile{{Path: "a.txt", Status: "A", Added: 1}}}
	if code := post(good); code != http.StatusNoContent {
		t.Fatalf("a good snapshot = %d", code)
	}
	if m, ok, _ := r.srv.projectStore.LatestDiffSnapshot(ctx, r.taskID, r.projID, ""); !ok || m.JobID != spec.ID {
		t.Errorf("stored = %+v %v", m, ok)
	}
	ranged := good
	ranged.From = from
	if code := post(ranged); code != http.StatusNoContent {
		t.Errorf("an asked range = %d", code)
	}
	other := good
	other.From = strings.Repeat("e", 40)
	if code := post(other); code != http.StatusBadRequest {
		t.Errorf("a range nobody asked for = %d", code)
	}
	wrong := good
	wrong.ProjectID = "someone-else"
	if code := post(wrong); code != http.StatusForbidden {
		t.Errorf("a project the job did not mark = %d", code)
	}
	off := false
	if _, err := r.srv.projectStore.Update(ctx, r.projID, project.Patch{ShowChanges: &off}); err != nil {
		t.Fatal(err)
	}
	if code := post(good); code != http.StatusForbidden {
		t.Errorf("after the owner turned it off = %d", code)
	}
	if _, ok, _ := r.srv.projectStore.LatestDiffSnapshot(ctx, r.taskID, r.projID, ""); ok {
		t.Error("a snapshot outlived show_changes going off")
	}
}

// The job marks a machine project for snapshots only while show_changes is on and the run writes,
// and names the commits of the task's approvals.
func TestRunnerJobMarksSnapshotProjects(t *testing.T) {
	f := newRunnerFixture(t, "ws1")
	ctx := context.Background()
	at := &types.AgentType{Name: "dev", Type: "dev"}
	sha := strings.Repeat("d", 40)
	f.launcher.diffFrom = func(context.Context, *task.Task) map[string][]string {
		return map[string][]string{f.project.ID: {sha}}
	}
	launch := func(n string, ro bool) runner.JobProject {
		t.Helper()
		cid, _, _, err := f.launcher.LaunchForStage(ctx, &task.Task{ID: "t1", WorkspaceID: "ws1", ProjectIDs: []string{f.project.ID}},
			types.StageInProgress, at, map[string]string{"INSTANCE_ID": "dev-task-t1-in_progress-" + n,
				runner.RunnerIDEnv: f.reg.RunnerID}, nil, nil, ro)
		if err != nil {
			t.Fatal(err)
		}
		j, err := f.store.GetJob(ctx, runner.JobIDFromRun(cid))
		if err != nil {
			t.Fatal(err)
		}
		return j.Spec.Projects[0]
	}
	if p := launch("1", false); !p.DiffSnapshot || len(p.DiffFrom) != 1 || p.DiffFrom[0] != sha {
		t.Errorf("on = %+v", p)
	}
	if p := launch("2", true); p.DiffSnapshot || p.DiffFrom != nil {
		t.Errorf("a read-only run = %+v", p)
	}
	off := false
	if _, err := f.projects.Update(ctx, f.project.ID, project.Patch{ShowChanges: &off}); err != nil {
		t.Fatal(err)
	}
	if p := launch("3", false); p.DiffSnapshot || p.DiffFrom != nil {
		t.Errorf("off = %+v", p)
	}
}

// A run on a real hostrun runner of a project whose code lives on the machine: the agent commits, the
// runner sends the diff, and the Cambios tab shows it.
func TestRunnerSnapshotEndToEnd(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not on PATH")
	}
	machineEnv(t)
	r := newSnapRig(t, "snap-e2e@test.com")
	ctx := t.Context()
	root := t.TempDir()
	src := filepath.Join(root, "mac-app")
	if err := os.MkdirAll(src, 0o750); err != nil {
		t.Fatal(err)
	}
	gitT(t, src, "init", "-q", "-b", "main")
	if err := os.WriteFile(filepath.Join(src, "README.md"), []byte("hi\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	gitT(t, src, "add", "-A")
	gitT(t, src, "commit", "-qm", "base")
	path := src
	if _, err := r.srv.projectStore.Update(ctx, r.projID, project.Patch{RunnerPath: &path}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.rs.Authenticate(ctx, r.reg.Credential, "test", runner.ProtocolVersion); err != nil {
		t.Fatal(err)
	}

	daemon := httptest.NewServer(r.h)
	defer daemon.Close()
	tmp := t.TempDir()
	entry := filepath.Join(tmp, "agent.sh")
	script := "set -eu\ncd \"$OCTOPUS_ROOT/projects/mac-app\"\necho changed > notes.txt\ngit add -A\ngit commit -qm agent\n"
	if err := os.WriteFile(entry, []byte(script), 0o600); err != nil {
		t.Fatal(err)
	}
	tk, err := r.srv.taskStore.Get(ctx, r.taskID)
	if err != nil {
		t.Fatal(err)
	}
	l := r.srv.runnerRoute.runner
	env := map[string]string{"INSTANCE_ID": "dev-task-" + r.taskID + "-1", "TASK_ID": r.taskID,
		runner.RunnerIDEnv: r.reg.RunnerID, "OCTOPUS_API": "http://host.docker.internal:8585"}
	cid, _, _, err := l.LaunchForStage(ctx, tk, types.StageInProgress, &types.AgentType{Name: "dev", Type: "dev"},
		env, nil, nil, false)
	if err != nil {
		t.Fatal(err)
	}
	exits := make(chan int, 1)
	l.OnExit(ctx, cid, func(code int, _, _ string) { exits <- code })
	l.report = func(context.Context, string, task.RunnerReport) {}
	cfg := &hostrun.Config{DaemonURL: daemon.URL, RunnerID: r.reg.RunnerID, Credential: r.reg.Credential,
		WorkDir: filepath.Join(tmp, "work"), Concurrency: 1, Entrypoint: entry, Roots: []string{root}}
	runHostRunner(t, cfg)
	deadline := time.After(90 * time.Second)
wait:
	for {
		select {
		case code := <-exits:
			if code != 0 {
				t.Fatalf("exit %d; log:\n%s", code, l.RunLogs(cid))
			}
			break wait
		case <-deadline:
			t.Fatalf("the run never ended; log:\n%s", l.RunLogs(cid))
		case <-time.After(200 * time.Millisecond):
			l.settle(context.Background())
		}
	}
	got := r.snap("", r.token).Projects[0]
	if got.Error != nil || got.Snapshot == nil || len(got.Files) != 1 || got.Files[0]["path"] != "notes.txt" {
		t.Fatalf("Cambios after the run = %+v; log:\n%s", got, l.RunLogs(cid))
	}
	if patch, _ := got.Files[0]["patch"].(string); !strings.Contains(patch, "+changed") {
		t.Errorf("patch = %q", patch)
	}
}

// A run that committed nothing sends the same commits: the tab keeps one snapshot, dated to that
// run's end, and a browser holding the older ETag gets the new time instead of a 304.
func TestTaskDiff_SameCommitsMovesSnapshotTime(t *testing.T) {
	t.Parallel()
	r := newSnapRig(t, "snap-touch@test.com")
	r.runnerAt(runner.ProtocolDiffSnapshot)
	ctx := t.Context()
	snap := project.DiffSnapshot{ProjectID: r.projID, Branch: "task-" + r.taskID, BaseBranch: "main",
		HeadSHA: strings.Repeat("a", 40), BaseSHA: strings.Repeat("b", 40), Commits: 1,
		Files: []project.TaskDiffFile{{Path: "a.txt", Status: "A", Added: 1, Blob: "b1", Patch: "+a\n", ShownLines: 1}}}
	first := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	m1, err := r.srv.projectStore.SaveDiffSnapshot(ctx, project.DiffSnapshotMeta{TaskID: r.taskID, JobID: "j1", CreatedAt: first}, snap)
	if err != nil {
		t.Fatal(err)
	}
	get := func(inm string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/tasks/"+r.taskID+"/diff", nil)
		req.Header.Set("Authorization", "Bearer "+r.token)
		if inm != "" {
			req.Header.Set("If-None-Match", inm)
		}
		w := httptest.NewRecorder()
		r.h.ServeHTTP(w, req)
		return w
	}
	w1 := get("")
	etag := w1.Header().Get("ETag")
	if w1.Code != http.StatusOK || etag == "" {
		t.Fatalf("first GET = %d, etag %q", w1.Code, etag)
	}

	second := first.Add(40 * time.Minute)
	m2, err := r.srv.projectStore.SaveDiffSnapshot(ctx, project.DiffSnapshotMeta{TaskID: r.taskID, JobID: "j2", CreatedAt: second}, snap)
	if err != nil {
		t.Fatal(err)
	}
	if m2.ID != m1.ID {
		t.Errorf("same commits stored a new row %s, want %s moved", m2.ID, m1.ID)
	}
	if hist, _ := r.srv.projectStore.DiffSnapshotHistory(ctx, r.taskID, r.projID); len(hist) != 1 {
		t.Errorf("history = %d rows, want 1", len(hist))
	}
	w2 := get(etag)
	if w2.Code != http.StatusOK {
		t.Fatalf("GET with the old ETag = %d, want 200 with the new time", w2.Code)
	}
	var out struct {
		Projects []struct {
			Snapshot struct {
				At time.Time `json:"at"`
			} `json:"snapshot"`
		} `json:"projects"`
	}
	if err := json.Unmarshal(w2.Body.Bytes(), &out); err != nil || len(out.Projects) != 1 {
		t.Fatalf("body = %s", w2.Body.String())
	}
	if at := out.Projects[0].Snapshot.At; !at.Equal(second) {
		t.Errorf("snapshot at = %s, want %s", at, second)
	}
}
