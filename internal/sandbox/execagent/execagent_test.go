package execagent

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestExecRoundTrip(t *testing.T) {
	const token = "sandbox-token"
	srv := httptest.NewServer(mux(NewServer(token)))
	defer srv.Close()
	ctx := context.Background()

	res, err := Exec(ctx, srv.Client(), srv.URL, token, ExecRequest{Command: []string{"sh", "-c", "echo hello"}})
	if err != nil {
		t.Fatalf("Exec: %v", err)
	}
	if strings.TrimSpace(res.Stdout) != "hello" || res.ExitCode != 0 {
		t.Errorf("got stdout=%q exit=%d, want hello/0", res.Stdout, res.ExitCode)
	}

	res, err = Exec(ctx, srv.Client(), srv.URL, token, ExecRequest{Command: []string{"sh", "-c", "echo oops >&2; exit 7"}})
	if err != nil {
		t.Fatalf("Exec (failing cmd): %v", err)
	}
	if res.ExitCode != 7 || !strings.Contains(res.Stderr, "oops") {
		t.Errorf("got exit=%d stderr=%q, want 7/oops", res.ExitCode, res.Stderr)
	}
}

func TestExecRejectsBadToken(t *testing.T) {
	srv := httptest.NewServer(mux(NewServer("right")))
	defer srv.Close()
	_, err := Exec(context.Background(), srv.Client(), srv.URL, "wrong", ExecRequest{Command: []string{"true"}})
	if err == nil || !strings.Contains(err.Error(), "401") {
		t.Errorf("bad token: err = %v, want a 401", err)
	}
}

func TestExecTimeout(t *testing.T) {
	const token = "t"
	srv := httptest.NewServer(mux(NewServer(token)))
	defer srv.Close()
	res, err := Exec(context.Background(), srv.Client(), srv.URL, token,
		ExecRequest{Command: []string{"sh", "-c", "sleep 5"}, TimeoutMs: 100})
	if err != nil {
		t.Fatalf("Exec: %v", err)
	}
	if !res.TimedOut {
		t.Errorf("expected TimedOut, got %+v", res)
	}
}

func TestServerRejectsGET(t *testing.T) {
	s := NewServer("t")
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/exec", nil))
	if rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("GET status = %d, want 405", rec.Code)
	}
}

func mux(s *Server) http.Handler {
	m := http.NewServeMux()
	m.Handle("/exec", s)
	return m
}

func TestExecTimeoutKillsChildren(t *testing.T) {
	const token = "t"
	srv := httptest.NewServer(mux(NewServer(token)))
	defer srv.Close()
	marker := filepath.Join(t.TempDir(), "child-survived")
	script := "(sleep 1; touch " + marker + ") & sleep 5"
	res, err := Exec(context.Background(), srv.Client(), srv.URL, token,
		ExecRequest{Command: []string{"sh", "-c", script}, TimeoutMs: 200})
	if err != nil {
		t.Fatalf("Exec: %v", err)
	}
	if !res.TimedOut {
		t.Fatalf("expected TimedOut, got %+v", res)
	}
	time.Sleep(1500 * time.Millisecond)
	if _, err := os.Stat(marker); err == nil {
		t.Error("the timed-out command's child kept running and wrote the marker")
	}
}

func TestExecKeepsBackgroundChildrenOnSuccess(t *testing.T) {
	const token = "t"
	srv := httptest.NewServer(mux(NewServer(token)))
	defer srv.Close()
	marker := filepath.Join(t.TempDir(), "child-ran")
	script := "(sleep 0.3; touch " + marker + ") >/dev/null 2>&1 & exit 0"
	res, err := Exec(context.Background(), srv.Client(), srv.URL, token,
		ExecRequest{Command: []string{"sh", "-c", script}})
	if err != nil || res.ExitCode != 0 {
		t.Fatalf("Exec: err=%v res=%+v", err, res)
	}
	time.Sleep(800 * time.Millisecond)
	if _, err := os.Stat(marker); err != nil {
		t.Error("a background child of a successful command was killed")
	}
}

// lineSignal is a live writer that says when a piece of stdout has come.
type lineSignal struct {
	mu   sync.Mutex
	buf  bytes.Buffer
	seen chan struct{}
	once sync.Once
}

func (l *lineSignal) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.buf.Write(p)
	l.once.Do(func() { close(l.seen) })
	return len(p), nil
}

func (l *lineSignal) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.String()
}

// A streamed exec hands stdout over while the command still runs, bytes intact even when a piece
// ends inside a character, and the result still carries the whole stdout.
func TestExecStreamHandsStdoutOverAsItPrints(t *testing.T) {
	const token = "t"
	srv := httptest.NewServer(mux(NewServer(token)))
	defer srv.Close()
	gate := filepath.Join(t.TempDir(), "go")
	// "ó" is two bytes; the first goes out alone, before the command waits.
	script := `printf 'Sigo grabando: la portada\303'; while [ ! -e ` + gate + ` ]; do sleep 0.05; done; printf '\263\n{"type":"result"}\n'`
	live := &lineSignal{seen: make(chan struct{})}
	type answer struct {
		res *ExecResult
		err error
	}
	done := make(chan answer, 1)
	go func() {
		res, err := ExecStream(context.Background(), srv.Client(), srv.URL, token,
			ExecRequest{Command: []string{"sh", "-c", script}}, live)
		done <- answer{res, err}
	}()
	select {
	case <-live.seen:
	case a := <-done:
		t.Fatalf("the exec ended (%v) before any stdout came live", a.err)
	case <-time.After(10 * time.Second):
		t.Fatal("no stdout came while the command ran")
	}
	if err := os.WriteFile(gate, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	a := <-done
	if a.err != nil || a.res.ExitCode != 0 {
		t.Fatalf("ExecStream = %+v, %v", a.res, a.err)
	}
	want := "Sigo grabando: la portadaó\n{\"type\":\"result\"}\n"
	if live.String() != want || a.res.Stdout != want {
		t.Errorf("live = %q, result = %q; want both %q", live.String(), a.res.Stdout, want)
	}
}

// An exec agent from before streaming ignores the flag and answers JSON: the result carries it all.
func TestExecStreamReadsAnOldAgentsAnswer(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"stdout":"hola\n","stderr":"","exit_code":0}`))
	}))
	defer srv.Close()
	var live bytes.Buffer
	res, err := ExecStream(context.Background(), srv.Client(), srv.URL, "t", ExecRequest{Command: []string{"true"}}, &live)
	if err != nil || res.Stdout != "hola\n" || live.Len() != 0 {
		t.Errorf("res = %+v, %v, live %q; want the JSON result and nothing live", res, err, live.String())
	}
}
