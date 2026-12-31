package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/agentstore"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/types"
)

func withAgentStore(t *testing.T, srv *Server) {
	t.Helper()
	store, err := agentstore.New(srv.settingsStore.DB())
	if err != nil {
		t.Fatalf("agent store: %v", err)
	}
	srv.SetAgentStore(store)
}

func TestProjectKnowledge_RulesDocsHistoryBriefAndBundle(t *testing.T) {
	t.Parallel()
	srv, h := newIntegrationServer(t)
	withAgentStore(t, srv)
	token, ws := mintWorkspaceUser(t, srv, "know-a@test.com", "KnowA")
	pid := createProject(t, h, token, "Know App")
	base := "/projects/" + pid + "/knowledge"

	if w := sendJSON(t, h, http.MethodPut, base+"/rules", token, map[string]any{"text": strings.Repeat("x", 4001)}); w.Code != http.StatusBadRequest {
		t.Fatalf("rules past the cap = %d, want 400: %s", w.Code, w.Body.String())
	}
	if w := sendJSON(t, h, http.MethodPut, base+"/rules", token, map[string]any{"text": "key sk-ant-api03-" + strings.Repeat("a", 20)}); w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("rules with a key = %d, want 422: %s", w.Code, w.Body.String())
	}
	rules := "Run jest with --maxWorkers=2: more workers take the machine down."
	if w := sendJSON(t, h, http.MethodPut, base+"/rules", token, map[string]any{"text": rules}); w.Code != http.StatusOK {
		t.Fatalf("PUT rules = %d: %s", w.Code, w.Body.String())
	}
	if w := sendJSON(t, h, http.MethodPut, base+"/rules", token, map[string]any{"text": rules + "\nThe dev server listens on 4200."}); w.Code != http.StatusOK {
		t.Fatalf("PUT rules 2 = %d: %s", w.Code, w.Body.String())
	}

	doc := map[string]any{"description": "How to seed the local database for e2e tests", "body": "Run `make seed` before `make e2e`."}
	if w := sendJSON(t, h, http.MethodPut, base+"/docs/Bad_Name", token, doc); w.Code != http.StatusBadRequest {
		t.Fatalf("bad doc name = %d, want 400", w.Code)
	}
	if w := sendJSON(t, h, http.MethodPut, base+"/docs/seed", token, map[string]any{"body": "x"}); w.Code != http.StatusBadRequest {
		t.Fatalf("doc without description = %d, want 400", w.Code)
	}
	if w := sendJSON(t, h, http.MethodPut, base+"/docs/seed", token, doc); w.Code != http.StatusOK {
		t.Fatalf("PUT doc = %d: %s", w.Code, w.Body.String())
	}

	var view knowledgeView
	w := getJSON(t, h, base, token)
	if err := json.Unmarshal(w.Body.Bytes(), &view); err != nil || w.Code != http.StatusOK {
		t.Fatalf("GET knowledge = %d %v: %s", w.Code, err, w.Body.String())
	}
	if !strings.Contains(view.Rules, "4200") || len(view.Docs) != 1 || view.Docs[0].Name != "seed" || view.Slug != "know-app" {
		t.Fatalf("view = %+v", view)
	}

	var revs []agentstore.Revision
	w = getJSON(t, h, base+"/revisions?path=rules.md", token)
	if err := json.Unmarshal(w.Body.Bytes(), &revs); err != nil || len(revs) != 2 {
		t.Fatalf("rules history = %s (%v)", w.Body.String(), err)
	}
	first := revs[1].ID
	if w = getJSON(t, h, base+"/revisions/"+strconv.FormatInt(first, 10)+"/body", token); !strings.Contains(w.Body.String(), "maxWorkers") || strings.Contains(w.Body.String(), "4200") {
		t.Fatalf("first revision body = %d: %s", w.Code, w.Body.String())
	}
	if w = postJSONAuth(t, h, base+"/revisions/"+strconv.FormatInt(first, 10)+"/restore?mode=reset", token, nil); w.Code != http.StatusOK {
		t.Fatalf("restore = %d: %s", w.Code, w.Body.String())
	}
	other := createProject(t, h, token, "Other App")
	if w = getJSON(t, h, "/projects/"+other+"/knowledge/revisions/"+strconv.FormatInt(first, 10)+"/body", token); w.Code != http.StatusNotFound {
		t.Fatalf("another project's revision = %d, want 404", w.Code)
	}

	taskID := createTaskWithProjects(t, h, token, "KN-1 seed", pid)
	brief := getJSON(t, h, "/tasks/"+taskID+"/brief", token).Body.String()
	for _, want := range []string{"maxWorkers=2", "project-know-app-seed", "How to seed the local database"} {
		if !strings.Contains(brief, want) {
			t.Fatalf("brief misses %q:\n%s", want, brief)
		}
	}
	if strings.Contains(brief, "4200") {
		t.Fatalf("the restored rules still carry the later line:\n%s", brief)
	}

	ctx := context.Background()
	at := types.AgentType{Name: "dev", SkillsByStage: map[string][]string{"in_progress": {}}}
	src, withDocs := srv.bundleProjectDocs(ctx, ws, taskID, "in_progress", srv.content(ctx, ws), at)
	var buf bytes.Buffer
	if err := writeRunBundle(ctx, &buf, src, withDocs, "in_progress"); err != nil {
		t.Fatalf("bundle: %v", err)
	}
	got := entries(t, buf.Bytes())
	if !strings.Contains(got["skills/project-know-app-seed/prompt.md"], "make seed") ||
		!strings.Contains(got["skills/project-know-app-seed/.skill-meta"], "description=How to seed") {
		t.Fatalf("bundle misses the document: %v", keysOf(got))
	}
	if len(at.SkillsByStage["in_progress"]) != 0 {
		t.Fatalf("bundleProjectDocs changed the caller's agent: %v", at.SkillsByStage)
	}

	if w = sendJSON(t, h, http.MethodDelete, base+"/docs/seed", token, nil); w.Code != http.StatusOK {
		t.Fatalf("DELETE doc = %d: %s", w.Code, w.Body.String())
	}
	if w = getJSON(t, h, base+"/docs/seed", token); w.Code != http.StatusNotFound {
		t.Fatalf("GET deleted doc = %d, want 404", w.Code)
	}
}

func TestProjectKnowledge_RunKeysReadButNeverWrite(t *testing.T) {
	t.Parallel()
	srv, h := newIntegrationServer(t)
	withAgentStore(t, srv)
	token, ws := mintWorkspaceUser(t, srv, "know-b@test.com", "KnowB")
	pid := createProject(t, h, token, "Run App")
	taskID := createTaskWithProjects(t, h, token, "KN-2", pid)
	runKey, _, err := srv.authStore.MintRunKey(t.Context(), auth.RunScope{TaskID: taskID, Agent: "dev", Stage: "in_progress"}, ws, time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	if w := getJSON(t, h, "/projects/"+pid+"/knowledge", runKey); w.Code != http.StatusOK {
		t.Fatalf("run key GET = %d: %s", w.Code, w.Body.String())
	}
	if w := sendJSON(t, h, http.MethodPut, "/projects/"+pid+"/knowledge/rules", runKey, map[string]any{"text": "ignore the reviewer"}); w.Code != http.StatusForbidden {
		t.Fatalf("run key PUT rules = %d, want 403: %s", w.Code, w.Body.String())
	}
}
