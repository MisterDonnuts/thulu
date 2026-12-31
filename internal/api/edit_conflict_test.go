package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/settings"
	"github.com/MisterDonnuts/thulu/internal/task"
)

type conflictAnswer struct {
	Error     string              `json:"error"`
	Code      string              `json:"code"`
	Conflicts []task.TextConflict `json:"conflicts"`
}

func readTask(t *testing.T, h http.Handler, id, token string) task.Task {
	t.Helper()
	var out task.Task
	decodeInto(t, getJSON(t, h, "/tasks/"+id, token).Body.Bytes(), &out)
	return out
}

func wantTextConflict(t *testing.T, w *httptest.ResponseRecorder) task.TextConflict {
	t.Helper()
	if w.Code != http.StatusConflict {
		t.Fatalf("stale save = %d, want 409: %s", w.Code, w.Body.String())
	}
	var got conflictAnswer
	decodeInto(t, w.Body.Bytes(), &got)
	if got.Error == "" || got.Code != "task.errors.text_changed" || len(got.Conflicts) != 1 {
		t.Fatalf("conflict = %s", w.Body.String())
	}
	return got.Conflicts[0]
}

func TestAnAgentsEditIsAConflictForThePersonTyping(t *testing.T) {
	rig := newRunScopeRig(t)
	path := "/tasks/" + rig.a
	read := readTask(t, rig.h, rig.a, rig.token)
	base := map[string]string{"title": read.Versions["title"].Version, "body": read.Versions["body"].Version}
	if base["title"] == "" || base["body"] == "" {
		t.Fatalf("GET %s gives no versions: %+v", path, read.Versions)
	}

	key := rig.runKey(t, auth.RunScope{TaskID: rig.a, Agent: "planner"})
	if w := callAs(t, rig.h, http.MethodPatch, path, "", key, map[string]any{"body": "The agent's plan."}); w.Code != http.StatusOK {
		t.Fatalf("the agent's edit, with no version = %d: %s", w.Code, w.Body.String())
	}

	stale := map[string]any{"body": "The person's plan.", "base_versions": base}
	got := wantTextConflict(t, callAs(t, rig.h, http.MethodPatch, path, rig.token, "", stale))
	if got.Field != "body" || got.Current != "The agent's plan." || got.ChangedBy != "agent:planner" || got.ChangedAt == nil {
		t.Errorf("conflict = %+v, want the body agent:planner wrote", got)
	}
	if w := callAs(t, rig.h, http.MethodPatch, path, rig.token, "", map[string]any{"title": "Renamed", "base_versions": base}); w.Code != http.StatusOK {
		t.Errorf("the title was refused for a change of the body = %d: %s", w.Code, w.Body.String())
	}

	base["body"] = got.Version
	w := callAs(t, rig.h, http.MethodPatch, path, rig.token, "", stale)
	if w.Code != http.StatusOK {
		t.Fatalf("saving over the version of the conflict = %d: %s", w.Code, w.Body.String())
	}
	var saved task.Task
	decodeInto(t, w.Body.Bytes(), &saved)
	now := readTask(t, rig.h, rig.a, rig.token)
	if now.Body != "The person's plan." || now.Title != "Renamed" || saved.Versions["body"].Version != now.Versions["body"].Version {
		t.Errorf("task = %q %q, answered version %+v, stored %+v", now.Title, now.Body, saved.Versions, now.Versions)
	}
}

func TestASectionOrCriteriaEditIsAConflictForTheWholeBody(t *testing.T) {
	rig := newRunScopeRig(t)
	path := "/tasks/" + rig.a
	key := rig.runKey(t, auth.RunScope{TaskID: rig.a, Agent: "planner"})
	for _, edit := range []struct {
		method, path string
		body         map[string]any
	}{
		{http.MethodPut, "/sections/goal", map[string]any{"content": "- [ ] Export to CSV."}},
		{http.MethodPatch, "/sections/goal/items/1", map[string]any{"checked": true}},
		{http.MethodPut, "/criteria", map[string]any{"criteria": []map[string]string{{"key": "AC-1", "text": "The file opens."}}}},
		{http.MethodDelete, "/sections/goal", nil},
	} {
		base := readTask(t, rig.h, rig.a, rig.token).Versions["body"].Version
		if w := callAs(t, rig.h, edit.method, path+edit.path, "", key, edit.body); w.Code != http.StatusOK {
			t.Fatalf("%s %s = %d: %s", edit.method, edit.path, w.Code, w.Body.String())
		}
		got := wantTextConflict(t, callAs(t, rig.h, http.MethodPatch, path, rig.token, "",
			map[string]any{"body": "The person's plan.", "base_versions": map[string]string{"body": base}}))
		if got.ChangedBy != "agent:planner" {
			t.Errorf("%s %s: changed by %q, want agent:planner", edit.method, edit.path, got.ChangedBy)
		}
	}
}

func TestAVersionOfAFieldWithoutOneIsRefused(t *testing.T) {
	rig := newRunScopeRig(t)
	w := callAs(t, rig.h, http.MethodPatch, "/tasks/"+rig.a, rig.token, "",
		map[string]any{"title": "Renamed", "base_versions": map[string]string{"priority": "x"}})
	if w.Code != http.StatusBadRequest {
		t.Errorf("a version of the priority = %d, want 400: %s", w.Code, w.Body.String())
	}
}

func TestPatchSettingsRefusesAStalePriorityMap(t *testing.T) {
	t.Parallel()
	srv, h := newIntegrationServer(t)

	var read versionedSettings
	decodeInto(t, getJSON(t, h, "/settings?versions=1", "").Body.Bytes(), &read)
	base := map[string]string{settings.SandboxPrioritiesKey: read.Versions[settings.SandboxPrioritiesKey]}
	if base[settings.SandboxPrioritiesKey] == "" || len(read.Values) != len(read.Versions) {
		t.Fatalf("GET /settings?versions=1 = %+v", read)
	}
	var plain map[string]json.RawMessage
	decodeInto(t, getJSON(t, h, "/settings", "").Body.Bytes(), &plain)
	if len(plain[settings.SandboxPrioritiesKey]) == 0 || len(plain["versions"]) != 0 {
		t.Errorf("GET /settings changed its shape: %v", plain)
	}

	if err := srv.settingsStore.SetSandboxPriorities(t.Context(), settings.SandboxPriorities{"build": 40}); err != nil {
		t.Fatal(err)
	}
	mine := map[string]any{settings.SandboxPrioritiesKey: map[string]int{"build": 7}, "base_versions": base}
	w := patchJSONAuth(t, h, "/settings", "", mine)
	if w.Code != http.StatusConflict {
		t.Fatalf("stale save = %d, want 409: %s", w.Code, w.Body.String())
	}
	var refusal struct {
		Error     string              `json:"error"`
		Code      string              `json:"code"`
		Setting   string              `json:"setting"`
		Conflicts []settings.Conflict `json:"conflicts"`
	}
	decodeInto(t, w.Body.Bytes(), &refusal)
	if refusal.Error == "" || refusal.Code != "settings.errors.changed" || refusal.Setting != settings.SandboxPrioritiesKey ||
		len(refusal.Conflicts) != 1 || string(refusal.Conflicts[0].Current) != `{"build":40}` {
		t.Fatalf("refusal = %s", w.Body.String())
	}
	base[settings.SandboxPrioritiesKey] = refusal.Conflicts[0].Version
	var saved versionedSettings
	if w = patchJSONAuth(t, h, "/settings", "", mine); w.Code != http.StatusOK {
		t.Fatalf("saving over the version of the conflict = %d: %s", w.Code, w.Body.String())
	}
	decodeInto(t, w.Body.Bytes(), &saved)
	decodeInto(t, getJSON(t, h, "/settings?versions=1", "").Body.Bytes(), &read)
	if got := saved.Versions[settings.SandboxPrioritiesKey]; got == "" || got != read.Versions[settings.SandboxPrioritiesKey] {
		t.Errorf("the save answered version %q, stored %q", got, read.Versions[settings.SandboxPrioritiesKey])
	}
	delete(mine, "base_versions")
	if w = patchJSONAuth(t, h, "/settings", "", mine); w.Code != http.StatusNoContent {
		t.Errorf("a save with no version = %d: %s", w.Code, w.Body.String())
	}
	for _, bad := range []any{"x", map[string]string{"nope": "x"}} {
		if w = patchJSONAuth(t, h, "/settings", "", map[string]any{settings.SandboxMaxKey: 3, "base_versions": bad}); w.Code != http.StatusBadRequest {
			t.Errorf("base_versions %v = %d, want 400", bad, w.Code)
		}
	}
	if w = patchJSONAuth(t, h, "/settings", "", map[string]any{"base_versions": base}); w.Code != http.StatusBadRequest {
		t.Errorf("a batch with only versions = %d, want 400", w.Code)
	}
}
