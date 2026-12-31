package hostrun

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/runner"
)

func updatingCLI(t *testing.T, script string) {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "claude"), []byte("#!/bin/sh\n"+script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
}

func TestUpdateEnginesRunsEachRequestOnce(t *testing.T) {
	log := filepath.Join(t.TempDir(), "calls")
	updatingCLI(t, `echo "$*" >>"`+log+`"; printf '\033[32mSuccessfully updated\033[0m\n'`)
	r := &Runner{pushInv: make(chan struct{}, 4)}
	req := []runner.EngineUpdate{{ID: "u1", Engine: "claude-code"}, {ID: "u2", Engine: "codex"}, {ID: "u3", Engine: "rm -rf"}}
	last := func() *runner.EngineUpdateState {
		return r.engUpd.stamp([]runner.EngineState{{Engine: "claude-code"}})[0].Update
	}

	r.updateEngines(t.Context(), req)
	if st := last(); st == nil || st.ID != "u1" {
		t.Fatalf("state = %+v", st)
	}
	deadline := time.Now().Add(10 * time.Second)
	for last().State == runner.EngineUpdateRunning && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if st := last(); st.State != runner.EngineUpdateDone || st.Detail != "Successfully updated" {
		t.Fatalf("state = %+v", st)
	}
	r.updateEngines(t.Context(), req)
	b, err := os.ReadFile(log)
	if err != nil || strings.TrimSpace(string(b)) != "update" {
		t.Errorf("calls = %q, %v; want one `claude update`", b, err)
	}
	if len(r.engUpd.last) != 1 {
		t.Errorf("updates = %+v", r.engUpd.last)
	}
}

func TestUpdateEngineReportsTheFailure(t *testing.T) {
	updatingCLI(t, "echo 'permission denied: /usr/lib/node_modules' >&2; exit 1")
	if st := updateEngine(t.Context(), "claude-code"); st.State != runner.EngineUpdateFailed || !strings.Contains(st.Detail, "permission denied") {
		t.Errorf("state = %+v", st)
	}
	updatingCLI(t, "exit 3")
	if st := updateEngine(t.Context(), "claude-code"); st.State != runner.EngineUpdateFailed || st.Detail == "" {
		t.Errorf("a silent failure needs a reason: %+v", st)
	}
}
