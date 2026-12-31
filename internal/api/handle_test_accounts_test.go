package api

import (
	"net/http"
	"strings"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/evidence"
)

func TestTestAccountsFollowEnvironmentPermissions(t *testing.T) {
	srv, h, store := evidenceServer(t)
	_, ws := registerUserInWorkspace(t, h, "owner@example.com", "Owner", "")
	viewer := mintKey(t, srv, ws, auth.RoleViewer, auth.PermAll)
	dev := mintKey(t, srv, ws, auth.RoleDeveloper, auth.PermAll)
	admin := mintKey(t, srv, ws, auth.RoleAdmin, auth.PermAll)

	w := keyDo(t, h, http.MethodPost, "/evidence/environments", dev, map[string]any{"name": "Staging", "base_url": "https://staging.example.com"})
	staging := decode[evidence.Environment](t, w)
	w = keyDo(t, h, http.MethodPost, "/evidence/environments", admin, map[string]any{"name": "Prod",
		"base_url": "https://example.com", "is_production": true})
	prod := decode[evidence.Environment](t, w)

	body := map[string]any{"name": "QA", "fields": map[string]string{"EMAIL": "qa@example.com", "PASSWORD": "hunter2"},
		"environment_ids": []string{staging.ID}}
	if w = keyDo(t, h, http.MethodPost, "/evidence/accounts", viewer, body); w.Code != http.StatusForbidden {
		t.Fatalf("viewer creates: %d", w.Code)
	}
	w = keyDo(t, h, http.MethodPost, "/evidence/accounts", dev, body)
	if w.Code != http.StatusCreated {
		t.Fatalf("developer creates on staging: %d %s", w.Code, w.Body)
	}
	qa := decode[evidence.Account](t, w)
	if strings.Contains(w.Body.String(), "hunter2") || strings.Contains(w.Body.String(), "qa@example.com") {
		t.Fatalf("values in the response: %s", w.Body)
	}

	w = keyDo(t, h, http.MethodGet, "/evidence/accounts", viewer, nil)
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), "hunter2") || !strings.Contains(w.Body.String(), "QA_PASSWORD") {
		t.Fatalf("list: %d %s", w.Code, w.Body)
	}
	w = keyDo(t, h, http.MethodGet, "/evidence/environments", viewer, nil)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"QA_PASSWORD"`) || !strings.Contains(w.Body.String(), `"accounts":[{`) {
		t.Fatalf("environments do not show the linked account: %s", w.Body)
	}

	if w = keyDo(t, h, http.MethodPatch, "/evidence/accounts/"+qa.ID, dev, map[string]any{"environment_ids": []string{staging.ID, prod.ID}}); w.Code != http.StatusForbidden {
		t.Fatalf("developer links production: %d %s", w.Code, w.Body)
	}
	if w = keyDo(t, h, http.MethodPatch, "/evidence/accounts/"+qa.ID, admin, map[string]any{"environment_ids": []string{staging.ID, prod.ID}}); w.Code != http.StatusOK {
		t.Fatalf("admin links production: %d %s", w.Code, w.Body)
	}
	if w = keyDo(t, h, http.MethodPatch, "/evidence/accounts/"+qa.ID, dev, map[string]any{"fields": map[string]string{"PASSWORD": "x"}}); w.Code != http.StatusForbidden {
		t.Fatalf("developer rewrites a production login: %d %s", w.Code, w.Body)
	}
	if w = keyDo(t, h, http.MethodPatch, "/evidence/accounts/"+qa.ID, dev, map[string]any{"environment_ids": []string{staging.ID}}); w.Code != http.StatusForbidden {
		t.Fatalf("developer unlinks production: %d %s", w.Code, w.Body)
	}
	if w = keyDo(t, h, http.MethodDelete, "/evidence/accounts/"+qa.ID, dev, nil); w.Code != http.StatusForbidden {
		t.Fatalf("developer deletes a production login: %d %s", w.Code, w.Body)
	}
	if w = keyDo(t, h, http.MethodPatch, "/evidence/accounts/"+qa.ID, dev, map[string]any{"name": "QA team"}); w.Code != http.StatusOK {
		t.Fatalf("developer renames: %d %s", w.Code, w.Body)
	}
	got, err := store.Secrets(t.Context(), ws, prod.ID)
	if err != nil || got["QA_PASSWORD"] != "hunter2" {
		t.Fatalf("prod secrets: %v %v", got, err)
	}
	if w = keyDo(t, h, http.MethodDelete, "/evidence/accounts/"+qa.ID, admin, nil); w.Code != http.StatusNoContent {
		t.Fatalf("admin deletes: %d %s", w.Code, w.Body)
	}
}
