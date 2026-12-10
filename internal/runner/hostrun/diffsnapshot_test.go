package hostrun

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/project"
	"github.com/MisterDonnuts/thulu/internal/runner"
)

// snapshotMirror lays a project out as linkProject does: a --no-checkout clone of the folder under
// WorkDir/repos and the task branch in a worktree of it, with one commit of the agent's. It returns
// the worktree and the commit the agent started from.
func snapshotMirror(t *testing.T, cfg *Config, projectID, branch string) (wt, start string) {
	t.Helper()
	src := t.TempDir()
	gitT(t, src, "init", "-q", "-b", "main")
	if err := os.WriteFile(filepath.Join(src, "a.txt"), []byte("a\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	gitT(t, src, "add", "-A")
	gitT(t, src, "commit", "-qm", "base")
	mirror := cfg.mirrorDir(projectID)
	gitT(t, filepath.Dir(src), "clone", "-q", "--no-checkout", src, mirror)
	wt = filepath.Join(t.TempDir(), "wt")
	gitT(t, mirror, "worktree", "add", "-q", "-b", branch, wt, "origin/main")
	if err := os.WriteFile(filepath.Join(wt, "b.txt"), []byte("b\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	gitT(t, wt, "add", "-A")
	gitT(t, wt, "commit", "-qm", "agent")
	start = trimNL(gitT(t, wt, "rev-parse", "HEAD"))
	if err := os.WriteFile(filepath.Join(wt, "c.txt"), []byte("c\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	gitT(t, wt, "add", "-A")
	gitT(t, wt, "commit", "-qm", "more")
	return wt, start
}

type snapshotDaemon struct {
	mu   sync.Mutex
	got  []project.DiffSnapshot
	deny map[string]int
}

func (d *snapshotDaemon) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost || r.URL.Path != "/runner/v1/jobs/j1/"+runner.DiffSnapshotPath ||
		r.Header.Get(runner.ProtocolHeader) != strconv.Itoa(runner.ProtocolVersion) {
		http.Error(w, "unexpected "+r.Method+" "+r.URL.Path, http.StatusNotFound)
		return
	}
	snap, err := project.DecodeDiffSnapshot(r.Body)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if code := d.deny[snap.ProjectID]; code != 0 {
		http.Error(w, "no", code)
		return
	}
	d.got = append(d.got, snap)
	w.WriteHeader(http.StatusNoContent)
}

// Only the projects the job marks send their changes, each with the ranges it names; a range whose
// commit the machine lacks sends nothing, and a refusal is a warning on the run, never a failure.
func TestDiffSnapshotsSendWhatTheJobMarks(t *testing.T) {
	daemon := &snapshotDaemon{deny: map[string]int{"p3": http.StatusForbidden}}
	srv := httptest.NewServer(daemon)
	defer srv.Close()
	cfg := &Config{DaemonURL: srv.URL, WorkDir: t.TempDir(), Credential: "orn_x"}
	wt1, start := snapshotMirror(t, cfg, "p1", "task-r1")
	wt2, _ := snapshotMirror(t, cfg, "p2", "task-r1")
	wt3, _ := snapshotMirror(t, cfg, "p3", "task-r1")
	j := &job{r: New(cfg, "test"), spec: &runner.JobSpec{ID: "j1", Projects: []runner.JobProject{
		{ID: "p1", Name: "one", Branch: "task-r1", DefaultBranch: "main", DiffSnapshot: true,
			DiffFrom: []string{start, strings.Repeat("e", 40)}},
		{ID: "p2", Name: "two", Branch: "task-r1", DefaultBranch: "main"},
		{ID: "p3", Name: "three", Branch: "task-r1", DefaultBranch: "main", DiffSnapshot: true},
		{ID: "p4", Name: "four", Branch: "task-r1", DefaultBranch: "main", DiffSnapshot: true, Source: runner.SourceDaemon},
	}}, wts: map[string]string{"p1": wt1, "p2": wt2, "p3": wt3}}

	warnings := j.diffSnapshots(t.Context())
	if len(warnings) != 1 || !strings.Contains(warnings[0], "three") {
		t.Errorf("warnings = %q, want one about the refused project", warnings)
	}
	if len(daemon.got) != 2 {
		t.Fatalf("snapshots = %+v, want p1's branch and its range", daemon.got)
	}
	whole, since := daemon.got[0], daemon.got[1]
	if whole.ProjectID != "p1" || whole.From != "" || whole.Branch != "task-r1" || len(whole.Files) != 2 || whole.Commits != 2 {
		t.Errorf("whole branch = %+v", whole)
	}
	if since.From != start || len(since.Files) != 1 || since.Files[0].Path != "c.txt" || since.Files[0].Patch == "" {
		t.Errorf("since the approval = %+v", since)
	}
}
