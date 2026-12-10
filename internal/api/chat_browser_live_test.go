package api

import (
	"bufio"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/chatruntime"
)

// liveUpstream stands in for thulu-browser's GET /live: it records the key it was opened with and
// streams until the client goes.
type liveUpstream struct {
	srv    *httptest.Server
	mu     sync.Mutex
	keys   []string
	status int
	ctype  string
}

func newLiveUpstream(t *testing.T) *liveUpstream {
	u := &liveUpstream{status: http.StatusOK, ctype: "text/event-stream"}
	u.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u.mu.Lock()
		u.keys = append(u.keys, r.Header.Get("X-API-Key")+"|"+r.URL.RawQuery)
		status, ctype := u.status, u.ctype
		u.mu.Unlock()
		w.Header().Set("Content-Type", ctype)
		w.WriteHeader(status)
		if status != http.StatusOK {
			return
		}
		_, _ = io.WriteString(w, "event: hello\ndata: {\"version\":\"2.3.0\"}\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	t.Cleanup(u.srv.Close)
	return u
}

func withLiveTarget(t *testing.T, fn func(chatID string) (chatruntime.LiveTarget, error)) {
	prev := chatBrowserLive
	chatBrowserLive = func(_ *Server, _ context.Context, id string) (chatruntime.LiveTarget, error) { return fn(id) }
	t.Cleanup(func() { chatBrowserLive = prev })
}

func openLiveStream(t *testing.T, base, path, token string) (*http.Response, *bufio.Reader, context.CancelFunc) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, base+path, nil)
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	return resp, bufio.NewReader(resp.Body), func() { cancel(); resp.Body.Close() }
}

func readUntil(t *testing.T, rd *bufio.Reader, want string) string {
	t.Helper()
	var seen strings.Builder
	for {
		line, err := rd.ReadString('\n')
		seen.WriteString(line)
		if strings.Contains(line, want) {
			return seen.String()
		}
		if err != nil {
			t.Fatalf("stream ended before %q: %s", want, seen.String())
		}
	}
}

func TestChatBrowserLiveRelaysTheStreamWithTheChatsKey(t *testing.T) {
	rig := newChatPrivacyRig(t)
	up := newLiveUpstream(t)
	withLiveTarget(t, func(id string) (chatruntime.LiveTarget, error) {
		h := http.Header{}
		h.Set("X-API-Key", "oct_raw_"+id)
		return chatruntime.LiveTarget{URL: up.srv.URL + "/live", Header: h}, nil
	})
	daemon := httptest.NewServer(rig.h)
	defer daemon.Close()

	sess := "0b6d2f0a-5c1e-4f3a-9d2b-7c1e2f3a4b5c"
	resp, rd, done := openLiveStream(t, daemon.URL, "/chats/"+rig.personal+"/browser/live?session="+sess, rig.ana)
	defer done()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status %d", resp.StatusCode)
	}
	if got := resp.Header.Get("Cache-Control"); got != "no-cache, no-transform" {
		t.Errorf("Cache-Control = %q", got)
	}
	if got := resp.Header.Get("X-Accel-Buffering"); got != "no" {
		t.Errorf("X-Accel-Buffering = %q", got)
	}
	readUntil(t, rd, ": connected")
	readUntil(t, rd, "event: hello")
	up.mu.Lock()
	keys := append([]string(nil), up.keys...)
	up.mu.Unlock()
	if len(keys) != 1 || keys[0] != "oct_raw_"+rig.personal+"|session="+sess {
		t.Errorf("upstream saw %v, want the chat's raw key and the session", keys)
	}
}

func TestChatBrowserLiveIsForThePersonWhoSeesTheChat(t *testing.T) {
	rig := newChatPrivacyRig(t)
	up := newLiveUpstream(t)
	withLiveTarget(t, func(string) (chatruntime.LiveTarget, error) {
		return chatruntime.LiveTarget{URL: up.srv.URL + "/live", Header: http.Header{}}, nil
	})
	if w := tokenDo(t, rig.h, http.MethodGet, "/chats/"+rig.personal+"/browser/live", rig.bob, nil); w.Code != http.StatusNotFound {
		t.Errorf("another person (an admin) = %d, want 404", w.Code)
	}
	key := mintKey(t, rig.srv, rig.ws, auth.RoleOwner, auth.PermTasksRead, auth.PermTasksWrite)
	r := httptest.NewRequest(http.MethodGet, "/chats/"+rig.personal+"/browser/live", nil)
	r.Header.Set("X-API-Key", key)
	w := httptest.NewRecorder()
	rig.h.ServeHTTP(w, r)
	if w.Code != http.StatusForbidden && w.Code != http.StatusNotFound {
		t.Errorf("an API key = %d, want 403 or 404: %s", w.Code, w.Body.String())
	}
	up.mu.Lock()
	defer up.mu.Unlock()
	if len(up.keys) != 0 {
		t.Errorf("the browser was opened for someone who may not watch it: %v", up.keys)
	}
}

func TestChatBrowserLiveUnavailableCodes(t *testing.T) {
	rig := newChatPrivacyRig(t)
	daemon := httptest.NewServer(rig.h)
	defer daemon.Close()
	up := newLiveUpstream(t)
	path := "/chats/" + rig.personal + "/browser/live"

	errCases := map[string]error{
		"not_running": chatruntime.ErrLiveNotRunning,
		"key_lost":    chatruntime.ErrLiveKeyLost,
	}
	for code, e := range errCases {
		withLiveTarget(t, func(string) (chatruntime.LiveTarget, error) { return chatruntime.LiveTarget{}, e })
		_, rd, done := openLiveStream(t, daemon.URL, path, rig.ana)
		body := readUntil(t, rd, "event: unavailable")
		line, _ := rd.ReadString('\n')
		done()
		if !strings.Contains(line, `"code":"`+code+`"`) {
			t.Errorf("%s: %s%s", code, body, line)
		}
	}

	for _, c := range []struct {
		status  int
		ctype   string
		viaExec bool
		code    string
	}{
		{http.StatusNotFound, "text/plain", false, "old_browser"},
		{http.StatusUnauthorized, "application/json", false, "refused"},
		{http.StatusTooManyRequests, "application/json", false, "busy"},
		{http.StatusMethodNotAllowed, "application/json", true, "old_image"},
		{http.StatusNotFound, "text/plain; charset=utf-8", true, "old_image"},
		{http.StatusNotFound, "application/json", true, "no_browser"},
	} {
		up.mu.Lock()
		up.status, up.ctype = c.status, c.ctype
		up.mu.Unlock()
		viaExec := c.viaExec
		withLiveTarget(t, func(string) (chatruntime.LiveTarget, error) {
			return chatruntime.LiveTarget{URL: up.srv.URL + "/live", Header: http.Header{}, ViaExec: viaExec}, nil
		})
		_, rd, done := openLiveStream(t, daemon.URL, path, rig.ana)
		readUntil(t, rd, "event: unavailable")
		line, _ := rd.ReadString('\n')
		done()
		if !strings.Contains(line, `"code":"`+c.code+`"`) || !strings.Contains(line, `"message":"`) {
			t.Errorf("upstream %d (exec %v): %s, want %s", c.status, c.viaExec, line, c.code)
		}
	}
}

func TestChatBrowserLiveEndsWhenTheTokenVersionIsBumped(t *testing.T) {
	rig := newChatPrivacyRig(t)
	rig.srv.streamRecheck = 20 * time.Millisecond
	up := newLiveUpstream(t)
	withLiveTarget(t, func(string) (chatruntime.LiveTarget, error) {
		return chatruntime.LiveTarget{URL: up.srv.URL + "/live", Header: http.Header{}}, nil
	})
	daemon := httptest.NewServer(rig.h)
	defer daemon.Close()
	_, rd, done := openLiveStream(t, daemon.URL, "/chats/"+rig.personal+"/browser/live", rig.ana)
	defer done()
	readUntil(t, rd, "event: hello")
	u, err := rig.srv.authStore.GetUserByEmail(t.Context(), rig.anaEmail)
	if err != nil {
		t.Fatal(err)
	}
	if err := rig.srv.authStore.BumpTokenVersion(t.Context(), u.ID); err != nil {
		t.Fatal(err)
	}
	ended := make(chan struct{})
	go func() {
		_, _ = io.Copy(io.Discard, rd)
		close(ended)
	}()
	select {
	case <-ended:
	case <-time.After(3 * time.Second):
		t.Fatal("the live stream stayed open after the person's token was revoked")
	}
}

func TestChatBrowserLiveIsUnbounded(t *testing.T) {
	r := httptest.NewRequest(http.MethodGet, "/chats/c-1/browser/live", nil)
	if !isUnboundedRoute(r) {
		t.Error("the live view must not get the request timeout")
	}
}
