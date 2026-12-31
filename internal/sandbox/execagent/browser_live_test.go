package execagent

import (
	"bufio"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/browserrun"
)

func liveMux(s *Server) http.Handler {
	m := http.NewServeMux()
	m.Handle("/exec", s)
	m.Handle(BrowserLivePath, s)
	m.Handle(BrowserAnswerPath, s)
	return m
}

func TestBrowserURLEnvMatchesBrowserrun(t *testing.T) {
	if browserURLEnv != browserrun.URLEnv {
		t.Fatalf("browserURLEnv = %q, browserrun.URLEnv = %q", browserURLEnv, browserrun.URLEnv)
	}
}

func TestBrowserLiveNeedsTheToken(t *testing.T) {
	s := NewServer("tok")
	s.getenv = func(string) string { return "http://127.0.0.1:3010/sse" }
	srv := httptest.NewServer(liveMux(s))
	defer srv.Close()
	resp, err := http.Get(srv.URL + BrowserLivePath)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("status = %d, want 401", resp.StatusCode)
	}
}

func TestBrowserLiveRefusesABrowserOffTheLoopback(t *testing.T) {
	for _, env := range []string{"", "http://thulu-browser:3000/sse", "http://10.0.0.4:3010/sse", "http://127.0.0.1/sse"} {
		s := NewServer("tok")
		s.getenv = func(string) string { return env }
		srv := httptest.NewServer(liveMux(s))
		req, _ := http.NewRequest(http.MethodGet, srv.URL+BrowserLivePath, nil)
		req.Header.Set("Authorization", "Bearer tok")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		srv.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Errorf("%q: status = %d, want 404", env, resp.StatusCode)
		}
	}
}

func TestBrowserLiveForwardsOnlyTheKeyAndAUUIDSessionAndStreams(t *testing.T) {
	type seen struct{ key, auth, cookie, query string }
	got := make(chan seen, 2)
	release := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got <- seen{r.Header.Get("X-API-Key"), r.Header.Get("Authorization"), r.Header.Get("Cookie"), r.URL.RawQuery}
		if r.URL.Path != "/live" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("event: hello\ndata: {}\n\n"))
		w.(http.Flusher).Flush()
		select {
		case <-release:
		case <-r.Context().Done():
			return
		}
		_, _ = w.Write([]byte("event: frame\ndata: abc\n\n"))
	}))
	defer upstream.Close()
	port := upstream.URL[strings.LastIndex(upstream.URL, ":")+1:]

	s := NewServer("tok")
	s.getenv = func(string) string { return "http://127.0.0.1:" + port + "/sse" }
	srv := httptest.NewServer(liveMux(s))
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	sess := "0b6d2f0a-5c1e-4f3a-9d2b-7c1e2f3a4b5c"
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+BrowserLivePath+"?session="+sess+"&x=1", nil)
	req.Header.Set("Authorization", "Bearer tok")
	req.Header.Set("X-API-Key", "oct_chat")
	req.Header.Set("Cookie", "s=1")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("status %d, type %q", resp.StatusCode, resp.Header.Get("Content-Type"))
	}
	up := <-got
	if up.key != "oct_chat" || up.auth != "" || up.cookie != "" || up.query != "session="+sess {
		t.Errorf("upstream saw %+v, want only the key and the session", up)
	}
	rd := bufio.NewReader(resp.Body)
	line, err := rd.ReadString('\n')
	if err != nil || line != "event: hello\n" {
		t.Fatalf("first line %q (%v): the first event must arrive before the upstream ends", line, err)
	}
	close(release)

	req2, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+BrowserLivePath+"?session=../../x", nil)
	req2.Header.Set("Authorization", "Bearer tok")
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatal(err)
	}
	resp2.Body.Close()
	if q := (<-got).query; q != "" {
		t.Errorf("a session that is not a UUID went upstream: %q", q)
	}
}

func TestBrowserActCarriesTheBodyAndTheKeyOnly(t *testing.T) {
	var got string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		got = r.Method + " " + r.URL.Path + " " + r.Header.Get("X-API-Key") + r.Header.Get("Authorization") + " " + string(raw)
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{"error":"late"}`))
	}))
	defer upstream.Close()
	s := NewServer("tok")
	s.getenv = func(string) string {
		return "http://127.0.0.1:" + upstream.URL[strings.LastIndex(upstream.URL, ":")+1:] + "/sse"
	}
	srv := httptest.NewServer(liveMux(s))
	defer srv.Close()
	post := func(token string) int {
		req, _ := http.NewRequest(http.MethodPost, srv.URL+BrowserAnswerPath, strings.NewReader(`{"pick":"e7"}`))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-API-Key", "oct_chat")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	if code := post("nope"); code != http.StatusUnauthorized || got != "" {
		t.Errorf("wrong token = %d, upstream saw %q", code, got)
	}
	if code := post("tok"); code != http.StatusConflict || got != `POST /live/answer oct_chat {"pick":"e7"}` {
		t.Errorf("status %d, upstream saw %q", code, got)
	}
}
