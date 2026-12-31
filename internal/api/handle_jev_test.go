package api

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/jev"
	"github.com/MisterDonnuts/thulu/internal/types"
)

var jevExecutor = types.Executor{Kind: types.ExecutorDecision, Provider: types.DecisionProviderJev}

func fakeTypeSafe(t *testing.T, calls *atomic.Int32) *httptest.Server {
	t.Helper()
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/v1/systemone" || r.Header.Get("Authorization") != "Bearer ts-key-example-only" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		body, _ := io.ReadAll(r.Body)
		if strings.Contains(string(body), "hunter2") {
			w.WriteHeader(http.StatusTeapot)
			return
		}
		var req map[string]json.RawMessage
		if json.Unmarshal(body, &req) != nil || req["questions"] == nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"answers":{"done":{"noul":0.12}},"usage":{"input_tokens":10}}`))
	}))
	t.Cleanup(ts.Close)
	return ts
}

func TestJevKeyStaysInTheDaemonAndOnlyJevRecordingsUseIt(t *testing.T) {
	srv, h, store := evidenceServer(t)
	var calls atomic.Int32
	ts := fakeTypeSafe(t, &calls)
	srv.jevClient = &jev.Client{HTTP: ts.Client()}
	_, ws := registerUserInWorkspace(t, h, "owner@example.com", "Owner", "")
	dev := mintKey(t, srv, ws, auth.RoleDeveloper, auth.PermAll)
	admin := mintKey(t, srv, ws, auth.RoleAdmin, auth.PermAll)

	set := map[string]any{"key": "ts-key-example-only", "base_url": "http://127.0.0.1:1", "daily_limit": 2}
	if w := keyDo(t, h, http.MethodPut, "/settings/jev", dev, set); w.Code != http.StatusForbidden {
		t.Fatalf("developer sets the key: %d", w.Code)
	}
	if w := keyDo(t, h, http.MethodPut, "/settings/jev", admin, map[string]any{"base_url": "http://example.com"}); w.Code != http.StatusBadRequest {
		t.Fatalf("plain http to a public host: %d %s", w.Code, w.Body)
	}
	set["base_url"] = ts.URL
	w := keyDo(t, h, http.MethodPut, "/settings/jev", admin, set)
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), "ts-key-example-only") || !strings.Contains(w.Body.String(), `"key_hint":"…only"`) {
		t.Fatalf("set: %d %s", w.Code, w.Body)
	}
	var sealed string
	if err := store.DB().QueryRow(`SELECT key_sealed FROM jev_settings WHERE workspace_id = $1`, ws).Scan(&sealed); err != nil || strings.Contains(sealed, "ts-key") {
		t.Fatalf("key stored in clear: %v", err)
	}
	if w = keyDo(t, h, http.MethodPost, "/settings/jev/check", admin, nil); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"ok":true`) {
		t.Fatalf("check: %d %s", w.Code, w.Body)
	}

	env := decode[evidence.Environment](t, keyDo(t, h, http.MethodPost, "/evidence/environments", dev,
		map[string]any{"name": "Staging", "base_url": "https://staging.example.com"}))
	pw := "hunter2-staging"
	if _, err := store.SetSecrets(t.Context(), ws, env.ID, map[string]*string{"QA_PASSWORD": &pw}); err != nil {
		t.Fatal(err)
	}
	c := decode[evidence.Case](t, keyDo(t, h, http.MethodPost, "/evidence/cases", dev, map[string]any{"title": "Buy"}))
	jevRec, err := store.CreateNewCaseRecording(t.Context(), ws, c.ID, env.ID, "chat-jev", "dev",
		evidence.RecordingMeta{What: "buy", Executor: jevExecutor})
	if err != nil {
		t.Fatal(err)
	}
	c2 := decode[evidence.Case](t, keyDo(t, h, http.MethodPost, "/evidence/cases", dev, map[string]any{"title": "Sell"}))
	if _, err := store.CreateNewCaseRecording(t.Context(), ws, c2.ID, env.ID, "chat-agent", "dev",
		evidence.RecordingMeta{What: "sell"}); err != nil {
		t.Fatal(err)
	}
	jevKey, _, _ := srv.authStore.MintRunKey(t.Context(), auth.RunScope{ChatID: "chat-jev", Agent: "developer", Stage: "chat"}, ws, time.Hour)
	agentKey, _, _ := srv.authStore.MintRunKey(t.Context(), auth.RunScope{ChatID: "chat-agent", Agent: "developer", Stage: "chat"}, ws, time.Hour)

	q := mustJSON(t, map[string]any{"state": map[string]string{"goal": "buy", "text": "logged in with hunter2-staging"},
		"questions": map[string]any{"done": map[string]string{"type": "noul", "instructions": "done?"}}})
	if w = keyRequest(t, h, http.MethodPost, "/evidence/recording/decide", agentKey, q, "application/json"); w.Code != http.StatusForbidden ||
		!strings.Contains(w.Body.String(), "tester_clicks") {
		t.Fatalf("an agent recording used Jev: %d %s", w.Code, w.Body)
	}
	if w = keyRequest(t, h, http.MethodPost, "/evidence/recording/decide", dev, q, "application/json"); w.Code != http.StatusForbidden {
		t.Fatalf("a person's key used Jev: %d %s", w.Code, w.Body)
	}
	probed := calls.Load()
	if w = keyRequest(t, h, http.MethodPost, "/evidence/recording/decide", jevKey, q, "application/json"); w.Code != http.StatusConflict ||
		calls.Load() != probed {
		t.Fatalf("a step after the turn ended: %d %s", w.Code, w.Body)
	}
	if err := srv.chatSvc.Runtime().BeginTurn("chat-jev"); err != nil {
		t.Fatal(err)
	}
	defer srv.chatSvc.Runtime().EndTurn("chat-jev")
	withImage := mustJSON(t, map[string]any{"state": map[string]string{}, "questions": map[string]any{"x": 1},
		"assets": map[string]any{"s.jpg": map[string]string{"type": "image"}}})
	if w = keyRequest(t, h, http.MethodPost, "/evidence/recording/decide", jevKey, withImage, "application/json"); w.Code != http.StatusBadRequest {
		t.Fatalf("an image went to Jev: %d %s", w.Code, w.Body)
	}
	before := calls.Load()
	w = keyRequest(t, h, http.MethodPost, "/evidence/recording/decide", jevKey, q, "application/json")
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"noul":0.12`) {
		t.Fatalf("forward: %d %s", w.Code, w.Body)
	}
	if calls.Load() != before+1 {
		t.Fatalf("calls: %d", calls.Load()-before)
	}
	if w = keyRequest(t, h, http.MethodPost, "/evidence/recording/decide", jevKey, q, "application/json"); w.Code != http.StatusOK {
		t.Fatalf("second call: %d %s", w.Code, w.Body)
	}
	if w = keyRequest(t, h, http.MethodPost, "/evidence/recording/decide", jevKey, q, "application/json"); w.Code != http.StatusTooManyRequests {
		t.Fatalf("over the limit: %d %s", w.Code, w.Body)
	}
	if calls.Load() != before+2 {
		t.Fatalf("a refused call reached TypeSafe: %d", calls.Load()-before)
	}
	log, err := store.DecisionLog(t.Context(), evidence.DecisionRef{RecordingID: jevRec.ID}, true)
	if err != nil || len(log) != 2 || !strings.Contains(string(log[0].Entry), "0.12") ||
		strings.Contains(string(log[0].Entry), "hunter2") {
		t.Fatalf("jev log: %v %+v", err, log)
	}
	if !strings.Contains(string(log[0].Request), `"questions"`) || strings.Contains(string(log[0].Request), "hunter2") ||
		len(log[0].Answer) == 0 {
		t.Fatalf("jev log request: %s %s", log[0].Request, log[0].Answer)
	}
	if brief, _ := store.DecisionLog(t.Context(), evidence.DecisionRef{RecordingID: jevRec.ID}, false); len(brief) != 2 || brief[0].Request != nil {
		t.Fatalf("jev log without full: %+v", brief)
	}
	got := decode[evidence.JevSettings](t, keyDo(t, h, http.MethodGet, "/settings/jev", dev, nil))
	if got.UsedToday != 2 || !got.Configured {
		t.Fatalf("settings: %+v", got)
	}

	limited := types.AgentType{Name: "rec", MCPByStage: map[string][]string{"chat": {"thulu-browser@browser_click+evidence_start"}}}
	at := srv.testerView(t.Context(), "chat-jev", &limited)
	if at.MCPByStage["chat"][0] != "thulu-browser@browser_click+evidence_start+evidence_drop_step+evidence_get_take+browser_drive" {
		t.Fatalf("jev chat grant: %v", at.MCPByStage["chat"])
	}
	if at = srv.testerView(t.Context(), "chat-agent", &limited); at.MCPByStage["chat"][0] != "thulu-browser@browser_click+evidence_start+evidence_drop_step+evidence_get_take" {
		t.Fatalf("agent chat grant: %v", at.MCPByStage["chat"])
	}
	whole := types.AgentType{Name: "rec", MCPByStage: map[string][]string{"chat": {"thulu-browser@write"}}}
	if at = srv.testerView(t.Context(), "chat-jev", &whole); at != &whole {
		t.Fatalf("a scope was narrowed: %v", at.MCPByStage["chat"])
	}

	if w = keyDo(t, h, http.MethodDelete, "/settings/jev", admin, nil); w.Code != http.StatusNoContent {
		t.Fatalf("delete: %d", w.Code)
	}
	if w = keyRequest(t, h, http.MethodPost, "/evidence/recording/decide", jevKey, q, "application/json"); w.Code != http.StatusPreconditionFailed {
		t.Fatalf("without a key: %d %s", w.Code, w.Body)
	}
}

func TestNewCaseDrivenByJevNeedsTheKeyAndTellsTheAgent(t *testing.T) {
	rig := newNewCaseRig(t)
	body := map[string]any{"project_id": rig.pid, "environment_id": rig.env.ID, "what": "Buy the cheapest pliers",
		"account": map[string]any{"label": "QA", "secrets": []string{"QA_EMAIL", "QA_PASSWORD"}}, "executor": jevExecutor}
	if w := postJSONAuth(t, rig.h, "/evidence/recordings", rig.ana, body); w.Code != http.StatusPreconditionFailed {
		t.Fatalf("jev without a key: %d %s", w.Code, w.Body)
	}
	if w := postJSONAuth(t, rig.h, "/evidence/recordings", rig.ana, map[string]any{"project_id": rig.pid,
		"environment_id": rig.env.ID, "what": "x", "executor": map[string]string{"kind": "robot"}}); w.Code != http.StatusBadRequest {
		t.Fatalf("unknown executor: %d %s", w.Code, w.Body)
	}
	if w := putJSON(t, rig.h, "/settings/jev", map[string]any{"key": "ts-key-example-only"}, rig.ana); w.Code != http.StatusOK {
		t.Fatalf("set key: %d %s", w.Code, w.Body)
	}
	w := postJSONAuth(t, rig.h, "/evidence/recordings", rig.ana, body)
	if w.Code != http.StatusCreated || !strings.Contains(w.Body.String(), `"executor":{"kind":"decision","provider":"jev"}`) {
		t.Fatalf("jev: %d %s", w.Code, w.Body)
	}
	created := decode[newCaseCreated](t, w)
	key := rig.chatKey(t, created.Recording.ChatID)
	if w = keyRequest(t, rig.h, http.MethodGet, "/evidence/recording", key, nil, ""); !strings.Contains(w.Body.String(), `"executor":{"kind":"decision","provider":"jev"}`) {
		t.Fatalf("the agent does not see the executor: %s", w.Body)
	}
	msgs, err := rig.srv.chatSvc.Store().ListMessages(t.Context(), created.Recording.ChatID, 10, "")
	if err != nil || len(msgs) == 0 || !strings.Contains(msgs[0].Text, "browser_drive") {
		t.Fatalf("brief does not hand the browser to Jev: %v %+v", err, msgs)
	}
}

func TestJevPictureNeedsTheWorkspaceSettingAndIsNotLogged(t *testing.T) {
	srv, h, store := evidenceServer(t)
	var header atomic.Value
	header.Store("")
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header.Store(r.Header.Get("TypeSafe-Danger-Zone-Images"))
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"answers":{"done":{"noul":0.12}},"usage":{"input_tokens":10}}`))
	}))
	t.Cleanup(ts.Close)
	srv.jevClient = &jev.Client{HTTP: ts.Client()}
	_, ws := registerUserInWorkspace(t, h, "owner@example.com", "Owner", "")
	admin := mintKey(t, srv, ws, auth.RoleAdmin, auth.PermAll)
	if w := keyDo(t, h, http.MethodPut, "/settings/jev", admin, map[string]any{"key": "ts-key-example-only", "base_url": ts.URL}); w.Code != http.StatusOK ||
		!strings.Contains(w.Body.String(), `"images":"off"`) {
		t.Fatalf("set: %d %s", w.Code, w.Body)
	}
	env := decode[evidence.Environment](t, keyDo(t, h, http.MethodPost, "/evidence/environments", admin,
		map[string]any{"name": "Staging", "base_url": "https://staging.example.com"}))
	c := decode[evidence.Case](t, keyDo(t, h, http.MethodPost, "/evidence/cases", admin, map[string]any{"title": "Buy"}))
	if _, err := store.CreateNewCaseRecording(t.Context(), ws, c.ID, env.ID, "chat-jev", "dev",
		evidence.RecordingMeta{What: "buy", Executor: jevExecutor}); err != nil {
		t.Fatal(err)
	}
	key, _, _ := srv.authStore.MintRunKey(t.Context(), auth.RunScope{ChatID: "chat-jev", Agent: "developer", Stage: "chat"}, ws, time.Hour)
	if err := srv.chatSvc.Runtime().BeginTurn("chat-jev"); err != nil {
		t.Fatal(err)
	}
	defer srv.chatSvc.Runtime().EndTurn("chat-jev")

	pixels := base64.StdEncoding.EncodeToString([]byte("\xff\xd8\xff\xe0 a page's pixels"))
	ask := func(data string) *httptest.ResponseRecorder {
		ref := "screenshot-0123456789"
		return keyRequest(t, h, http.MethodPost, "/evidence/recording/decide", key, mustJSON(t, map[string]any{
			"state": map[string]string{"screenshot": ref}, "questions": map[string]any{"done": map[string]string{"type": "noul"}},
			"assets": map[string]any{ref: map[string]string{"type": "image", "format": "jpg", "data_base64": data}}}), "application/json")
	}
	if w := ask(pixels); w.Code != http.StatusBadRequest {
		t.Fatalf("a picture went out with pictures off: %d %s", w.Code, w.Body)
	}
	if w := keyDo(t, h, http.MethodPut, "/settings/jev", admin, map[string]any{"images": "sometimes"}); w.Code != http.StatusBadRequest {
		t.Fatalf("an unknown mode: %d %s", w.Code, w.Body)
	}
	if w := keyDo(t, h, http.MethodPut, "/settings/jev", admin, map[string]any{"images": "doubt"}); w.Code != http.StatusOK {
		t.Fatalf("turn pictures on: %d %s", w.Code, w.Body)
	}
	if w := keyRequest(t, h, http.MethodGet, "/evidence/recording", key, nil, ""); !strings.Contains(w.Body.String(), `"images":"doubt"`) {
		t.Fatalf("the browser does not learn the mode: %d %s", w.Code, w.Body)
	}
	if w := ask(base64.StdEncoding.EncodeToString([]byte("<html>not a picture"))); w.Code != http.StatusBadRequest {
		t.Fatalf("something else went out as a picture: %d %s", w.Code, w.Body)
	}
	if w := ask(pixels); w.Code != http.StatusOK || header.Load() != "true" {
		t.Fatalf("a picture with pictures on: %d %s header %q", w.Code, w.Body, header.Load())
	}
	var logged string
	if err := store.DB().QueryRow(`SELECT request::text FROM jev_calls ORDER BY id DESC LIMIT 1`).Scan(&logged); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(logged, pixels) || !strings.Contains(logged, `"bytes"`) {
		t.Fatalf("the log keeps the picture: %s", logged)
	}
}
