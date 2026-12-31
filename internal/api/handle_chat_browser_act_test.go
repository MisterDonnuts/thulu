package api

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/chatruntime"
)

func TestChatBrowserAnswerAndPointReachTheChatsBrowser(t *testing.T) {
	rig := newChatPrivacyRig(t)
	var seen []string
	status, reply := http.StatusOK, `{"ok":true}`
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		seen = append(seen, r.Method+" "+r.URL.Path+" "+r.Header.Get("X-API-Key")+" "+string(raw))
		w.WriteHeader(status)
		_, _ = io.WriteString(w, reply)
	}))
	t.Cleanup(up.Close)
	prev := chatBrowserLive
	chatBrowserLive = func(_ *Server, _ context.Context, id string) (chatruntime.LiveTarget, error) {
		return chatruntime.LiveTarget{URL: up.URL + "/live", Header: http.Header{"X-Api-Key": {"oct_raw_" + id}}}, nil
	}
	t.Cleanup(func() { chatBrowserLive = prev })
	base := "/chats/" + rig.personal + "/browser/"

	if w := postJSONAuth(t, rig.h, base+"answer", rig.ana, map[string]any{"pick": " e7 "}); w.Code != http.StatusOK {
		t.Fatalf("answer: %d %s", w.Code, w.Body)
	}
	reply = `{"element":{"name":"Play"}}`
	if w := postJSONAuth(t, rig.h, base+"point", rig.ana, map[string]any{"x": 10.5, "y": 20}); w.Code != http.StatusOK || w.Body.String() != reply {
		t.Fatalf("point: %d %s", w.Code, w.Body)
	}
	want := []string{"POST /live/answer oct_raw_" + rig.personal + ` {"pick":"e7","hint":""}`,
		"POST /live/point oct_raw_" + rig.personal + ` {"x":10.5,"y":20}`}
	if strings.Join(seen, "\n") != strings.Join(want, "\n") {
		t.Errorf("browser saw %q, want %q", seen, want)
	}
	if w := postJSONAuth(t, rig.h, base+"answer", rig.ana, map[string]any{"pick": " "}); w.Code != http.StatusBadRequest {
		t.Errorf("empty answer: %d", w.Code)
	}
	if w := postJSONAuth(t, rig.h, base+"answer", rig.bob, map[string]any{"pick": "e7"}); w.Code != http.StatusNotFound {
		t.Errorf("another person: %d, want 404", w.Code)
	}
	if key := mintKey(t, rig.srv, rig.ws, auth.RoleOwner, auth.PermAll); keyDo(t, rig.h, http.MethodPost, base+"answer", key, map[string]any{"pick": "e7"}).Code < 400 {
		t.Error("an API key answered for the person")
	}
	if len(seen) != 2 {
		t.Errorf("a refused call reached the browser: %q", seen)
	}
	for upstream, want := range map[int]int{http.StatusConflict: http.StatusConflict, http.StatusNotFound: http.StatusConflict, http.StatusInternalServerError: http.StatusBadGateway} {
		status = upstream
		if w := postJSONAuth(t, rig.h, base+"answer", rig.ana, map[string]any{"pick": "e7"}); w.Code != want {
			t.Errorf("browser %d → %d, want %d", upstream, w.Code, want)
		}
	}
}

func TestPausingARecordingStopsTheClicksInTheBrowser(t *testing.T) {
	rig := newNewCaseRig(t)
	w := postJSONAuth(t, rig.h, "/evidence/recordings", rig.ana, map[string]any{"project_id": rig.pid, "environment_id": rig.env.ID, "what": "Buy pliers"})
	if w.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", w.Code, w.Body)
	}
	rec := decode[newCaseCreated](t, w).Recording
	held := 0
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/live/hold" {
			held++
		}
		_, _ = io.WriteString(w, `{"held":true}`)
	}))
	t.Cleanup(up.Close)
	prev := chatBrowserLive
	chatBrowserLive = func(*Server, context.Context, string) (chatruntime.LiveTarget, error) {
		return chatruntime.LiveTarget{URL: up.URL + "/live"}, nil
	}
	t.Cleanup(func() { chatBrowserLive = prev })
	if w := postJSONAuth(t, rig.h, "/chats/"+rec.ChatID+"/turn/cancel", rig.ana, map[string]any{}); w.Code != http.StatusOK || held != 1 {
		t.Errorf("cancel: %d %s, browser held %d times", w.Code, w.Body, held)
	}
	if rig.srv.evidenceStore.CloseRecording(t.Context(), rec.ID) != nil {
		t.Fatal("close the recording")
	}
	postJSONAuth(t, rig.h, "/chats/"+rec.ChatID+"/turn/cancel", rig.ana, map[string]any{})
	if held != 1 {
		t.Error("a chat with no open recording reached for a browser")
	}
}
