package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/evidence"
)

type newCaseRig struct {
	srv   *Server
	h     http.Handler
	store *evidence.Store
	ws    string
	ana   string // owner
	bob   string // another member
	pid   string
	env   evidence.Environment
}

func newNewCaseRig(t *testing.T) *newCaseRig {
	t.Helper()
	srv, h, store := evidenceServer(t)
	rig := &newCaseRig{srv: srv, h: h, store: store}
	rig.ana, rig.ws = registerUserInWorkspace(t, h, "ana-nc@example.com", "Ana", "")
	u, err := srv.authStore.CreateUser(t.Context(), "bob-nc@example.com", "Bob")
	if err != nil {
		t.Fatal(err)
	}
	if err := srv.authStore.AddMember(t.Context(), rig.ws, u.ID, auth.RoleAdmin); err != nil {
		t.Fatal(err)
	}
	if rig.bob, err = auth.IssueJWT(auth.Claims{UserID: u.ID, Email: u.Email, WorkspaceID: rig.ws, Role: auth.RoleAdmin}); err != nil {
		t.Fatal(err)
	}
	setupChatAgent(t, srv, "tester")
	if w := postJSONAuth(t, h, "/llm-profiles", rig.ana, map[string]any{
		"name": "team", "engine": "claude-code", "key": "sk-ant-api-nc-1", "is_default": true,
	}); w.Code != http.StatusCreated {
		t.Fatalf("llm profile: %d %s", w.Code, w.Body)
	}
	rig.pid = createProject(t, h, rig.ana, "shop")
	w := postJSONAuth(t, h, "/evidence/environments", rig.ana,
		map[string]any{"project_id": rig.pid, "name": "staging", "base_url": "https://staging.example.com"})
	if w.Code != http.StatusCreated {
		t.Fatalf("env: %d %s", w.Code, w.Body)
	}
	rig.env = decode[evidence.Environment](t, w)
	email, pw, other := "qa@example.com", "s3cret!", "x"
	if _, err := store.SetSecrets(t.Context(), rig.ws, rig.env.ID, map[string]*string{
		"QA_EMAIL": &email, "QA_PASSWORD": &pw, "ADMIN_PASSWORD": &other}); err != nil {
		t.Fatal(err)
	}
	if err := store.EnsureDefaultCollections(t.Context(), rig.ws, rig.pid, "UTC", "en"); err != nil {
		t.Fatal(err)
	}
	return rig
}

type newCaseCreated struct {
	Recording struct {
		ID     string `json:"id"`
		ChatID string `json:"chat_id"`
		Status string `json:"status"`
		Mode   string `json:"mode"`
	} `json:"recording"`
	Case struct {
		ID  string `json:"id"`
		Key string `json:"key"`
	} `json:"case"`
	Agent struct {
		Type string `json:"type"`
	} `json:"agent"`
}

func (rig *newCaseRig) create(t *testing.T, what string, secrets ...string) newCaseCreated {
	t.Helper()
	w := postJSONAuth(t, rig.h, "/evidence/recordings", rig.ana, map[string]any{
		"project_id": rig.pid, "environment_id": rig.env.ID, "what": what,
		"account": map[string]any{"label": "QA", "secrets": secrets},
	})
	if w.Code != http.StatusCreated {
		t.Fatalf("create new case: %d %s", w.Code, w.Body)
	}
	return decode[newCaseCreated](t, w)
}

func (rig *newCaseRig) chatKey(t *testing.T, chatID string) string {
	t.Helper()
	key, _, err := rig.srv.authStore.MintRunKey(t.Context(), auth.RunScope{ChatID: chatID, Agent: "tester", Stage: "chat"}, rig.ws, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func TestNewCaseCreateValidates(t *testing.T) {
	rig := newNewCaseRig(t)
	for _, c := range []struct {
		body map[string]any
		code int
		key  string
	}{
		{map[string]any{"project_id": rig.pid, "environment_id": rig.env.ID, "what": "  "}, 400, "api.evidence_new_case.errors.what_required"},
		{map[string]any{"project_id": rig.pid, "environment_id": rig.env.ID, "what": strings.Repeat("a", 4001)}, 400, "api.evidence_new_case.errors.what_too_long"},
		{map[string]any{"project_id": rig.pid, "environment_id": rig.env.ID, "what": "x",
			"account": map[string]any{"label": "QA", "secrets": []string{"NOPE"}}}, 400, "api.evidence_new_case.errors.account_secret_unknown"},
		{map[string]any{"project_id": rig.pid, "environment_id": rig.env.ID, "what": "x", "feature_id": "f-missing"}, 400, "api.evidence_new_case.errors.feature_unknown"},
	} {
		w := postJSONAuth(t, rig.h, "/evidence/recordings", rig.ana, c.body)
		if w.Code != c.code || errCode(t, w) != c.key {
			t.Errorf("%v = %d %s, want %d %s", c.body["what"], w.Code, w.Body, c.code, c.key)
		}
	}
	other := createProject(t, rig.h, rig.ana, "blog")
	f, err := rig.store.CreateFeature(t.Context(), rig.ws, "Ana", evidence.Feature{ProjectID: other, Name: "Blog"}, true)
	if err != nil {
		t.Fatal(err)
	}
	if w := postJSONAuth(t, rig.h, "/evidence/recordings", rig.ana, map[string]any{"project_id": rig.pid,
		"environment_id": rig.env.ID, "what": "x", "feature_id": f.ID}); w.Code != http.StatusBadRequest {
		t.Errorf("a feature of another project = %d, want 400", w.Code)
	}
	w := postJSONAuth(t, rig.h, "/evidence/recordings", rig.ana, map[string]any{"project_id": other, "environment_id": rig.env.ID, "what": "x"})
	if w.Code != http.StatusConflict || errCode(t, w) != "api.evidence_new_case.errors.env_not_for_project" {
		t.Errorf("env of another project = %d %s", w.Code, w.Body)
	}
	if body := getJSON(t, rig.h, "/chats?include_archived=true", rig.ana).Body.String(); strings.Contains(body, `"agent_type":"tester"`) {
		t.Errorf("a refused new case left a chat behind: %s", body)
	}
}

func TestNewCaseFlow(t *testing.T) {
	rig := newNewCaseRig(t)
	ctx := t.Context()
	created := rig.create(t, "Quiero comprobar que el modo oscuro\nqueda guardado", "QA_EMAIL", "QA_PASSWORD")
	if !strings.HasPrefix(created.Case.Key, "D-") || created.Recording.Mode != "new" || created.Recording.Status != "open" ||
		created.Agent.Type != "tester" {
		t.Fatalf("created %+v", created)
	}
	draft, err := rig.store.GetCase(ctx, rig.ws, created.Case.ID, false)
	if err != nil || draft.State != evidence.StateDraft || draft.Title != "Quiero comprobar que el modo oscuro" {
		t.Fatalf("draft %+v %v", draft, err)
	}
	msgs, err := rig.srv.chatSvc.Store().ListMessages(ctx, created.Recording.ChatID, 10, "")
	if err != nil || len(msgs) == 0 {
		t.Fatalf("brief: %v %v", msgs, err)
	}
	brief := msgs[0]
	if brief.Metadata["brief"] != "evidence_new_case" || !strings.Contains(brief.Text, "QA_EMAIL, QA_PASSWORD") ||
		strings.Contains(brief.Text, "ADMIN_PASSWORD") || !strings.Contains(brief.Text, "evidence_drop_step") {
		t.Errorf("brief meta %v text %q", brief.Metadata, brief.Text)
	}
	// The brief carries the writing rules on its own: a session lost to a stop, or an agent copy
	// without the skill, still writes to the person in plain words.
	if !strings.Contains(brief.Text, "PASS/FAIL") || !strings.Contains(brief.Text, "Do not ask which feature") {
		t.Errorf("brief without the plain-words rule: %q", brief.Text)
	}

	// Only the person whose chat it is sees the recording.
	list := decode[struct {
		Recordings []struct {
			ID   string            `json:"id"`
			Case map[string]string `json:"case"`
		} `json:"recordings"`
	}](t, getJSON(t, rig.h, "/evidence/recordings?project_id="+rig.pid+"&status=open", rig.ana))
	if len(list.Recordings) != 1 || list.Recordings[0].ID != created.Recording.ID || list.Recordings[0].Case["key"] != created.Case.Key {
		t.Errorf("ana's list = %+v", list)
	}
	if body := getJSON(t, rig.h, "/evidence/recordings", rig.bob).Body.String(); strings.Contains(body, created.Recording.ID) {
		t.Errorf("bob's list shows ana's recording: %s", body)
	}
	for _, c := range []struct{ method, path string }{
		{http.MethodGet, "/evidence/recordings/" + created.Recording.ID},
		{http.MethodPost, "/evidence/recordings/" + created.Recording.ID + "/save"},
		{http.MethodDelete, "/evidence/recordings/" + created.Recording.ID},
	} {
		if w := tokenDo(t, rig.h, c.method, c.path, rig.bob, map[string]any{}); w.Code != http.StatusNotFound {
			t.Errorf("bob %s %s = %d, want 404", c.method, c.path, w.Code)
		}
	}

	// The chat's agent: what, the account, and only the account's secrets.
	key := rig.chatKey(t, created.Recording.ChatID)
	w := keyRequest(t, rig.h, http.MethodGet, "/evidence/recording", key, nil, "")
	rec := decode[struct {
		Mode    string `json:"mode"`
		What    string `json:"what"`
		Account struct {
			Label   string   `json:"label"`
			Secrets []string `json:"secrets"`
		} `json:"account"`
		Replay any `json:"replay"`
	}](t, w)
	if w.Code != http.StatusOK || rec.Mode != "new" || !strings.HasPrefix(rec.What, "Quiero comprobar") || rec.Account.Label != "QA" ||
		len(rec.Account.Secrets) != 2 || rec.Replay != nil {
		t.Fatalf("recording for the agent: %d %s", w.Code, w.Body)
	}
	if w := keyRequest(t, rig.h, http.MethodGet, "/evidence/recording/secrets/QA_PASSWORD", key, nil, ""); w.Code != http.StatusOK {
		t.Errorf("account secret = %d", w.Code)
	}
	// The account narrows what the brief names; the route still serves the environment's secrets.
	if w := keyRequest(t, rig.h, http.MethodGet, "/evidence/recording/secrets/ADMIN_PASSWORD", key, nil, ""); w.Code != http.StatusOK {
		t.Errorf("a secret outside the account = %d, want 200", w.Code)
	}
	if body := keyRequest(t, rig.h, http.MethodPost, "/evidence/recordings", key, mustJSON(t, map[string]any{
		"project_id": rig.pid, "environment_id": rig.env.ID, "what": "x"}), "application/json"); body.Code != http.StatusForbidden {
		t.Errorf("a chat key opening a new case = %d, want 403", body.Code)
	}

	// The agent saves the take: the draft gets the take's title, the recording stays open.
	take := `{"version":1,"title":"` + created.Case.Key + ` · El modo oscuro queda guardado","base_url":"https://staging.example.com","steps":[{"kind":"navigate","url":"/"}]}`
	body, _ := json.Marshal(map[string]any{"take": json.RawMessage(take), "feature_name": "Apariencia"})
	w = keyRequest(t, rig.h, http.MethodPut, "/evidence/recording/take", key, body, "application/json")
	if w.Code != http.StatusOK {
		t.Fatalf("save take: %d %s", w.Code, w.Body)
	}
	saved := decode[struct {
		Case        evidence.Case  `json:"case"`
		Batch       evidence.Batch `json:"batch"`
		RecordingID string         `json:"recording_id"`
	}](t, w)
	if saved.RecordingID != created.Recording.ID || saved.Case.Title != "El modo oscuro queda guardado" || saved.Batch.Total != 1 {
		t.Fatalf("saved %+v", saved)
	}
	tooLong, _ := json.Marshal(map[string]any{"take": json.RawMessage(take), "feature_name": strings.Repeat("x", 61)})
	if w := keyRequest(t, rig.h, http.MethodPut, "/evidence/recording/take", key, tooLong, "application/json"); w.Code != http.StatusBadRequest {
		t.Errorf("feature name of 61 runes = %d", w.Code)
	}

	type state struct {
		Replay *struct {
			BatchID string `json:"batch_id"`
			Status  string `json:"status"`
			Current bool   `json:"current"`
			Run     *struct {
				Outcome string           `json:"outcome"`
				Writes  []evidence.Write `json:"writes"`
			} `json:"run"`
		} `json:"replay"`
		Proposal *struct {
			Feature     map[string]string `json:"feature"`
			SafeForProd bool              `json:"safe_for_prod"`
			SafeReason  struct {
				Code string         `json:"code"`
				Args map[string]any `json:"args"`
			} `json:"safe_reason"`
			OtherEnvs   []evidence.EnvRef `json:"other_envs"`
			Collections []struct {
				ID      string `json:"id"`
				Mode    string `json:"mode"`
				Checked bool   `json:"checked"`
				Locked  bool   `json:"locked"`
			} `json:"collections"`
		} `json:"proposal"`
		CanSave struct {
			Allowed bool   `json:"allowed"`
			Code    string `json:"code"`
		} `json:"can_save"`
	}
	path := "/evidence/recordings/" + created.Recording.ID
	st := decode[state](t, getJSON(t, rig.h, path, rig.ana))
	if st.Replay == nil || st.Replay.BatchID != saved.Batch.ID || st.CanSave.Code != "replay_pending" || st.Proposal != nil {
		t.Fatalf("pending: %+v", st)
	}
	if w := postJSONAuth(t, rig.h, path+"/save", rig.ana, map[string]any{}); w.Code != http.StatusPreconditionFailed ||
		errCode(t, w) != "api.evidence_new_case.errors.not_verified" {
		t.Errorf("save before the replay = %d %s", w.Code, w.Body)
	}

	// The replay passes; it wrote PATCH /preferences, so production is not proposed.
	if _, err := rig.store.StartBatch(ctx, saved.Batch.ID, "runner-test"); err != nil {
		t.Fatal(err)
	}
	run, err := rig.store.ClaimNextRun(ctx, rig.ws, saved.Batch.ID)
	if err != nil || run == nil {
		t.Fatalf("claim: %v %v", run, err)
	}
	if _, err := rig.store.FinishRun(ctx, rig.ws, saved.Batch.ID, run.ID, evidence.RunResult{Status: evidence.RunPass,
		Writes: []evidence.Write{{Method: "PATCH", Path: "/preferences", Count: 1}}}); err != nil {
		t.Fatal(err)
	}
	st = decode[state](t, getJSON(t, rig.h, path, rig.ana))
	if st.CanSave.Code != "ok" || !st.CanSave.Allowed || st.Replay.Run == nil || st.Replay.Run.Outcome != "pass" || !st.Replay.Current {
		t.Fatalf("passed: %+v %+v", st.CanSave, st.Replay)
	}
	if st.Proposal == nil || st.Proposal.Feature["name"] != "Apariencia" || st.Proposal.Feature["id"] != "" ||
		st.Proposal.SafeForProd || st.Proposal.SafeReason.Code != "writes" || st.Proposal.SafeReason.Args["path"] != "/preferences" ||
		len(st.Proposal.OtherEnvs) != 1 {
		t.Fatalf("proposal: %+v", st.Proposal)
	}
	if w := keyRequest(t, rig.h, http.MethodGet, "/evidence/recording", key, nil, ""); !strings.Contains(w.Body.String(), `"proposal":{`) {
		t.Errorf("the agent does not see the proposal: %s", w.Body)
	}

	// An API key may not decide production safety.
	apiKey := mintKey(t, rig.srv, rig.ws, auth.RoleOwner, auth.PermAll)
	saveBody, _ := json.Marshal(map[string]any{"new_feature_name": "Apariencia"})
	if w := keyRequest(t, rig.h, http.MethodPost, path+"/save", apiKey, saveBody, "application/json"); w.Code != http.StatusForbidden {
		t.Errorf("save with an API key = %d, want 403", w.Code)
	}
	var pick string
	for _, c := range st.Proposal.Collections {
		switch {
		case c.Mode == evidence.ModePick && !c.Checked && !c.Locked:
			pick = c.ID // Smoke runs on deploys: an unsafe case is not proposed for it
		case c.Mode == evidence.ModeAll && (!c.Checked || !c.Locked):
			t.Errorf("an all-cases collection must be checked and locked: %+v", c)
		case c.Mode == evidence.ModePick:
			t.Errorf("a case that writes is proposed for a deploy collection: %+v", c)
		}
	}
	if pick == "" || len(st.Proposal.Collections) != 2 {
		t.Fatalf("collections: %+v", st.Proposal.Collections)
	}
	w = postJSONAuth(t, rig.h, path+"/save", rig.ana, map[string]any{
		"new_feature_name": "Apariencia", "safe_for_prod": false, "collection_ids": []string{pick, "c-unknown"},
		"title": "El modo oscuro queda guardado"})
	if w.Code != http.StatusOK {
		t.Fatalf("save: %d %s", w.Code, w.Body)
	}
	done := decode[struct {
		Case struct {
			ID  string `json:"id"`
			Key string `json:"key"`
		} `json:"case"`
		Runs     []map[string]any `json:"runs"`
		Warnings []any            `json:"warnings"`
	}](t, w)
	if !strings.HasPrefix(done.Case.Key, "EV-") || len(done.Warnings) != 0 || len(done.Runs) != 2 {
		t.Errorf("saved %+v", done)
	}
	if ids, _ := rig.store.CollectionCaseIDs(ctx, pick); len(ids) != 1 || ids[0] != done.Case.ID {
		t.Errorf("members of the picked collection = %v", ids)
	}
	lib, err := rig.store.GetCase(ctx, rig.ws, done.Case.ID, false)
	if err != nil || lib.State != evidence.StateLibrary || lib.FeatureID == "" || lib.SafeForProd {
		t.Errorf("library case %+v %v", lib, err)
	}
	if rec, _, _ := rig.store.GetRecording(ctx, rig.ws, created.Recording.ID); rec.Status != evidence.RecordingSaved {
		t.Errorf("recording status %q, want saved", rec.Status)
	}
	if w := postJSONAuth(t, rig.h, path+"/save", rig.ana, map[string]any{}); w.Code != http.StatusConflict {
		t.Errorf("second save = %d, want 409", w.Code)
	}
	if w := tokenDo(t, rig.h, http.MethodDelete, path, rig.ana, nil); w.Code != http.StatusConflict {
		t.Errorf("discarding a saved case = %d, want 409", w.Code)
	}
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestNewCaseNeedsAReadyAgent(t *testing.T) {
	srv, h, _ := evidenceServer(t)
	token, _ := registerUserInWorkspace(t, h, "noagent-nc@example.com", "NA", "")
	_ = srv
	pid := createProject(t, h, token, "shop")
	env := decode[evidence.Environment](t, postJSONAuth(t, h, "/evidence/environments", token,
		map[string]any{"project_id": pid, "name": "staging", "base_url": "https://staging.example.com"}))
	w := postJSONAuth(t, h, "/evidence/recordings", token, map[string]any{"project_id": pid, "environment_id": env.ID, "what": "x"})
	if w.Code != http.StatusPreconditionFailed {
		t.Errorf("no chat agent = %d %s, want 412", w.Code, w.Body)
	}
}

func TestNewCaseDiscard(t *testing.T) {
	rig := newNewCaseRig(t)
	created := rig.create(t, "Probar el logout")
	w := tokenDo(t, rig.h, http.MethodDelete, "/evidence/recordings/"+created.Recording.ID, rig.ana, nil)
	if w.Code != http.StatusNoContent {
		t.Fatalf("discard: %d %s", w.Code, w.Body)
	}
	if _, err := rig.store.GetCase(t.Context(), rig.ws, created.Case.ID, false); err == nil {
		t.Error("the draft survived Descartar")
	}
	if _, err := rig.srv.chatSvc.Store().GetChat(t.Context(), created.Recording.ChatID); err == nil {
		t.Error("the chat survived Descartar")
	}
}
