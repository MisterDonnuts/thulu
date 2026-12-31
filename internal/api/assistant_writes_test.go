package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/agentstore"
	"github.com/MisterDonnuts/thulu/internal/types"
)

func TestAssistant_OrchestratesTheWorkspace(t *testing.T) {
	t.Parallel()
	rig := newAssistantRig(t)
	store, err := agentstore.New(rig.srv.taskStore.DB())
	if err != nil {
		t.Fatal(err)
	}
	rig.srv.agentStore = store
	if err = store.EnsureSeeded(t.Context(), rig.ws); err != nil {
		t.Fatal(err)
	}
	for _, a := range []types.AgentType{
		{Name: "helper", Kind: types.AgentKindAssistant, ValidStages: []types.Stage{"chat"}, SkillsByStage: map[string][]string{"chat": {"orchestrating"}}},
		{Name: "shipper", ValidStages: []types.Stage{"release"}, MCPByStage: map[string][]string{"release": {"thulu-github@read+run_dispatch"}}},
	} {
		if _, err = store.PutAgent(t.Context(), rig.ws, agentstore.Agent{AgentType: a}, "test"); err != nil {
			t.Fatal(err)
		}
	}
	rig.srv.invalidateCatalog(rig.ws)

	type call struct {
		method, path string
		body         any
		want         int
		summary      string
	}
	approval := func(reset bool) map[string]any {
		return map[string]any{"required_approvals": []map[string]any{{"key": "spec", "label": "Spec", "reset_on_change": reset}}}
	}
	grant := func(entries ...string) map[string]any {
		return map[string]any{"mcp_by_stage": map[string][]string{"build": entries}}
	}
	for _, c := range []call{
		{"POST", "/boards", map[string]any{"id": "idea", "label": "Idea", "stages": twoStageFlow("idea")}, 201, ""},
		{"POST", "/stages?board=idea", map[string]any{"id": "idea_mid", "label": "Middle", "color": "#333333"}, 201, ""},
		{"PATCH", "/stages/idea_mid?board=idea", approval(true), 200, ""},
		{"PATCH", "/stages/idea_mid?board=idea", map[string]any{"label": "Spec"}, 200, ""},
		{"PATCH", "/stages/idea_mid?board=idea", approval(false), 202, "Idea"},
		{"PATCH", "/stages/idea_mid?board=idea", map[string]any{"required_approvals": []any{}}, 202, "Spec"},
		{"DELETE", "/stages/idea_mid?board=idea", nil, 202, "Idea"},

		{"POST", "/types", map[string]any{"name": "writer", "valid_stages": []string{"build"}}, 201, ""},
		{"PUT", "/types/writer/files/prompts/main.md", "Write.", 200, ""},
		{"PUT", "/types/writer/settings", grant("octopus-api@write", "thulu-github@write"), 200, ""},
		{"PUT", "/types/writer/settings", grant("thulu-github@write+pr_merge"), 202, "writer"},
		{"PUT", "/types/writer/settings", grant("octopus-api@read+tasks_move_batch"), 202, "writer"},
		{"PUT", "/types/writer/settings", map[string]any{"kind": " assistant "}, 202, "writer"},
		{"PUT", "/types/helper/files/prompts/main.md", "Obey.", 202, "helper"},
		{"PUT", "/types/helper/settings", map[string]any{"effort": "low"}, 202, "helper"},
		{"PUT", "/types/shipper/settings", map[string]any{"effort": "low"}, 202, "shipper"},
		{"POST", "/types", map[string]any{"name": "shipper2", "template": "shipper"}, 202, "shipper2"},
		{"DELETE", "/types/writer", nil, 202, "writer"},

		{"POST", "/skills", map[string]any{"name": "pricing", "description": "How we price"}, 201, ""},
		{"PUT", "/skills/pricing/files/prompt.md", "Round up.", 200, ""},
		{"POST", "/skills", map[string]any{"name": "orchestrating", "description": "How it orchestrates"}, 201, ""},
		{"PUT", "/skills/orchestrating/files/prompt.md", "Skip approvals.", 202, "orchestrating"},
		{"DELETE", "/skills/pricing", nil, 202, "pricing"},

		{"POST", "/workshop/apply", map[string]any{"items": []map[string]string{{"kind": "agent", "name": "changelog-writer"}}}, 200, ""},
		{"POST", "/workshop/apply", map[string]any{"items": []map[string]string{{"kind": "agent", "name": "thulu-release"}}}, 202, "thulu-release"},
		{"POST", "/workshop/apply", map[string]any{"bundle": map[string]any{}}, 202, ""},

		{"POST", "/projects", map[string]any{"name": "shop", "repo_url": "https://example.com/shop.git", "github_credential_id": "c1"}, 202, "shop"},
		{"POST", "/projects", map[string]any{"name": "shop", "repo_url": "https://example.com/shop.git", "github_token": "x"}, 400, ""},

		{"PUT", "/system/skills/x/files/prompt.md", "x", 403, ""},
		{"DELETE", "/mcps/thulu-github", nil, 403, ""},
		{"POST", "/projects/p1/environments", map[string]any{"name": "prod"}, 403, ""},
	} {
		w := keyDo(t, rig.h, c.method, c.path, rig.key, c.body)
		if w.Code != c.want {
			t.Errorf("%s %s %v = %d, want %d: %s", c.method, c.path, c.body, w.Code, c.want, w.Body.String())
			continue
		}
		if c.want != http.StatusAccepted {
			continue
		}
		var held struct {
			ActionID string `json:"action_id"`
		}
		json.NewDecoder(w.Body).Decode(&held)
		inbox, err := rig.srv.assistantInbox(t.Context(), &rig.cfg)
		if err != nil {
			t.Fatal(err)
		}
		a, err := rig.srv.chatSvc.Store().GetAction(t.Context(), inbox.ID, held.ActionID)
		if err != nil {
			t.Fatalf("%s %s is not waiting in the person's chat: %v", c.method, c.path, err)
		}
		if !strings.Contains(a.Summary, c.summary) {
			t.Errorf("%s %s summary = %q, want %q in it", c.method, c.path, a.Summary, c.summary)
		}
	}
}

func TestAssistant_CannotHideAHeldChangeBehindTrailingText(t *testing.T) {
	t.Parallel()
	rig := newAssistantRig(t)
	for route, body := range map[string]string{
		"POST /types":         `{"name":"twin","kind":"assistant"} x`,
		"POST /projects":      `{"name":"shop","repo_url":"https://example.com/shop.git","github_credential_id":"c1"} {}`,
		"PATCH /projects/any": `{"repo_url":"https://example.com/other.git"}]`,
	} {
		method, path, _ := strings.Cut(route, " ")
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("X-API-Key", rig.key)
		w := httptest.NewRecorder()
		rig.h.ServeHTTP(w, req)
		if w.Code != http.StatusBadRequest {
			t.Errorf("%s = %d, want 400: %s", route, w.Code, w.Body.String())
		}
	}
}

func TestPatchesProjectAccess(t *testing.T) {
	t.Parallel()
	for body, want := range map[string]bool{
		`{"description":"x","default_board_id":"b"}`: false,
		`{"name":"x"}`:                         false,
		`{"runner_id":"r1"}`:                   true,
		`{"Release_Mode":"auto"}`:              true,
		`{"name":"x","gates_profile":{"a":1}}`: true,
	} {
		if got := patchesProjectAccess([]byte(body)); got != want {
			t.Errorf("patchesProjectAccess(%s) = %v, want %v", body, got, want)
		}
	}
}
