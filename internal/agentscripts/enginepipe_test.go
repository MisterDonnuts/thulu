package agentscripts

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func pipeRun(t *testing.T, engine string) (string, int, time.Duration, string) {
	t.Helper()
	log := filepath.Join(t.TempDir(), "session.log")
	script := `source "$1"; _thulu_engine_pipe "$2" bash -c "$3"; echo "code=$?"`
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bashOrSkip(t), "-c", script, "pipe",
		filepath.Join(snippetsDir(t), "engine-pipe.sh"), log, engine)
	cmd.Env = append(os.Environ(), "TMPDIR="+t.TempDir())
	start := time.Now()
	out, err := cmd.CombinedOutput()
	took := time.Since(start)
	if err != nil {
		t.Fatalf("pipe: %v\n%s", err, out)
	}
	code := -1
	if i := strings.LastIndex(string(out), "code="); i >= 0 {
		_, _ = fmt.Sscanf(string(out[i:]), "code=%d", &code)
	}
	b, _ := os.ReadFile(log)
	return string(out), code, took, string(b)
}

func uniqueSleep(t *testing.T) string {
	t.Helper()
	line := fmt.Sprintf("sleep %d", 700000+time.Now().UnixNano()%100000)
	t.Cleanup(func() { _ = exec.Command("pkill", "-f", "^"+line+"$").Run() })
	return line
}

func running(line string) bool {
	return exec.Command("pgrep", "-f", "^"+line+"$").Run() == nil
}

func TestEnginePipeReturnsWhenTheEngineExitsAndKillsWhatItLeft(t *testing.T) {
	sleep := uniqueSleep(t)
	out, code, took, log := pipeRun(t, "echo before; "+sleep+" & echo after; exit 3")
	if took > 5*time.Second {
		t.Fatalf("took %s: the pipe waited for the engine's background child", took)
	}
	if code != 3 {
		t.Fatalf("exit code %d, want the engine's 3\n%s", code, out)
	}
	if !strings.Contains(log, "before") || !strings.Contains(log, "after") {
		t.Fatalf("session.log %q lacks the engine's output", log)
	}
	if !strings.Contains(out, "before") {
		t.Fatalf("stdout %q lacks the engine's output", out)
	}
	deadline := time.Now().Add(2 * time.Second)
	for running(sleep) && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	if running(sleep) {
		t.Fatal("the engine's background child survived the engine")
	}
}

func TestEnginePipeDoesNotWaitForAChildThatLeftTheGroup(t *testing.T) {
	sleep := uniqueSleep(t)
	detach := "perl -e 'use POSIX; POSIX::setsid(); exec @ARGV' --"
	if _, err := exec.LookPath("setsid"); err == nil {
		detach = "setsid"
	} else if _, err := exec.LookPath("perl"); err != nil {
		t.Skip("needs setsid or perl")
	}
	_, code, took, log := pipeRun(t, "echo before; "+detach+" "+sleep+" & sleep 0.3; exit 0")
	if took > 10*time.Second {
		t.Fatalf("took %s: the pipe waited for a detached child", took)
	}
	if code != 0 || !strings.Contains(log, "before") {
		t.Fatalf("code %d, log %q", code, log)
	}
}

func TestEntrypointRunsTheEngineThroughThePipe(t *testing.T) {
	b, err := os.ReadFile(filepath.Join(filepath.Dir(snippetsDir(t)), "entrypoint-base.sh"))
	if err != nil {
		t.Fatal(err)
	}
	src := string(b)
	if !strings.Contains(src, `_thulu_engine_pipe "$OUTPUT_DIR/session.log"`) {
		t.Fatal("entrypoint-base.sh does not run the engine through _thulu_engine_pipe")
	}
	if strings.Contains(src, `| tee -a "$OUTPUT_DIR/session.log"`) {
		t.Fatal("entrypoint-base.sh still pipes the engine into tee")
	}
}

func TestEnginePipeKeepsStdoutBlockingWhenNodeOwnsStderr(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("needs node")
	}
	log := filepath.Join(t.TempDir(), "session.log")
	engine := `node -e 'process.stderr.write(""); setTimeout(() => {}, 4000)' & sleep 0.5; ` +
		`head -c 300000 /dev/zero | tr '\0' a | cat; echo; kill $! 2>/dev/null; exit 0`
	// The reader behind tee waits a second, so the fifo fills while cat is still writing.
	script := `source "$1"; { _thulu_engine_pipe "$2" bash -c "$3"; echo "code=$?"; } | { sleep 1; cat; }`
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bashOrSkip(t), "-c", script, "pipe",
		filepath.Join(snippetsDir(t), "engine-pipe.sh"), log, engine)
	cmd.Env = append(os.Environ(), "TMPDIR="+t.TempDir())
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("pipe: %v\n%s", err, out)
	}
	b, _ := os.ReadFile(log)
	if n := strings.Count(string(b), "a"); n < 300000 || strings.Contains(string(b), "temporarily unavailable") {
		t.Fatalf("session.log has %d of 300000 bytes; cat lost its stdout:\n%.300s", n, b)
	}
	if !strings.Contains(string(out), "code=0") {
		t.Fatalf("want code=0, got:\n%.300s", out[max(0, len(out)-300):])
	}
}
