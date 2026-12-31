package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/agentstore"
	stagepkg "github.com/MisterDonnuts/thulu/internal/stage"
	"github.com/MisterDonnuts/thulu/internal/testpg"
)

type categoryRig struct {
	t   *testing.T
	srv *Server
	ws  string
}

func newCategoryRig(t *testing.T) *categoryRig {
	t.Helper()
	store, err := agentstore.New(testpg.New(t))
	if err != nil {
		t.Fatal(err)
	}
	srv := &Server{agentsDir: t.TempDir(), boards: stagepkg.StaticBoards()}
	srv.SetAgentStore(store)
	t.Setenv(OperatorWorkspaceEnv, "")
	r := &categoryRig{t: t, srv: srv, ws: "ws-categories"}
	for _, name := range []string{"dev", "reviewer"} {
		w := httptest.NewRecorder()
		srv.handleCreateAgent(w, tenantRequestBody(http.MethodPost, "/types", r.ws, `{"name":"`+name+`"}`))
		if w.Code != http.StatusCreated {
			t.Fatalf("create agent %s: %d %s", name, w.Code, w.Body.String())
		}
	}
	return r
}

func (r *categoryRig) do(h http.HandlerFunc, method, path, body string, values map[string]string) *httptest.ResponseRecorder {
	r.t.Helper()
	req := tenantRequestBody(method, path, r.ws, body)
	for k, v := range values {
		req.SetPathValue(k, v)
	}
	w := httptest.NewRecorder()
	h(w, req)
	return w
}

func (r *categoryRig) list() agentstore.Categories {
	r.t.Helper()
	w := r.do(r.srv.handleListAgentCategories, http.MethodGet, "/agent-categories", "", nil)
	if w.Code != http.StatusOK {
		r.t.Fatalf("GET /agent-categories = %d: %s", w.Code, w.Body)
	}
	var out agentstore.Categories
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		r.t.Fatal(err)
	}
	return out
}

func (r *categoryRig) create(name string) agentstore.Category {
	r.t.Helper()
	w := r.do(r.srv.handleCreateAgentCategory, http.MethodPost, "/agent-categories", `{"name":"`+name+`"}`, nil)
	if w.Code != http.StatusCreated {
		r.t.Fatalf("create %q = %d: %s", name, w.Code, w.Body)
	}
	var c agentstore.Category
	if err := json.Unmarshal(w.Body.Bytes(), &c); err != nil {
		r.t.Fatal(err)
	}
	return c
}

func TestAgentCategories_FileAgentsReorderRenameAndDelete(t *testing.T) {
	r := newCategoryRig(t)
	if got := r.list(); len(got.Categories) != 0 || len(got.Agents) != 0 {
		t.Fatalf("a new workspace has no categories: %+v", got)
	}

	build := r.create("  Desarrollo  ")
	review := r.create("Revisión")
	if build.Name != "Desarrollo" || build.Position != 0 || review.Position != 1 {
		t.Fatalf("created %+v and %+v, want trimmed names at the end of the list", build, review)
	}
	if w := r.do(r.srv.handleCreateAgentCategory, http.MethodPost, "/agent-categories", `{"name":"desarrollo"}`, nil); w.Code != http.StatusConflict {
		t.Errorf("a name already taken, in another case = %d, want 409", w.Code)
	}
	if w := r.do(r.srv.handleCreateAgentCategory, http.MethodPost, "/agent-categories", `{"name":"   "}`, nil); w.Code != http.StatusBadRequest {
		t.Errorf("a blank name = %d, want 400", w.Code)
	}

	set := func(agent, id string) int {
		return r.do(r.srv.handleSetAgentCategory, http.MethodPut, "/agent-categories/agents/"+agent,
			`{"category_id":"`+id+`"}`, map[string]string{"name": agent}).Code
	}
	if code := set("dev", build.ID); code != http.StatusNoContent {
		t.Fatalf("file dev = %d", code)
	}
	if code := set("reviewer", review.ID); code != http.StatusNoContent {
		t.Fatalf("file reviewer = %d", code)
	}
	if code := set("ghost", build.ID); code != http.StatusNotFound {
		t.Errorf("file an agent that does not exist = %d, want 404", code)
	}
	if code := set("dev", "nope"); code != http.StatusNotFound {
		t.Errorf("file under a category that does not exist = %d, want 404", code)
	}
	if got := r.list().Agents; got["dev"] != build.ID || got["reviewer"] != review.ID {
		t.Fatalf("agents = %v", got)
	}

	order := func(body string) int {
		return r.do(r.srv.handleReorderAgentCategories, http.MethodPut, "/agent-categories/order", body, nil).Code
	}
	if code := order(`{"ids":["` + review.ID + `"]}`); code != http.StatusBadRequest {
		t.Errorf("an order missing a category = %d, want 400", code)
	}
	if code := order(`{"ids":["` + review.ID + `","` + build.ID + `"]}`); code != http.StatusNoContent {
		t.Fatalf("reorder = %d", code)
	}
	if got := r.list().Categories; got[0].ID != review.ID || got[1].ID != build.ID {
		t.Fatalf("after reorder = %+v", got)
	}

	if w := r.do(r.srv.handleRenameAgentCategory, http.MethodPatch, "/agent-categories/"+build.ID,
		`{"name":"Código"}`, map[string]string{"id": build.ID}); w.Code != http.StatusNoContent {
		t.Fatalf("rename = %d: %s", w.Code, w.Body)
	}
	if w := r.do(r.srv.handleRenameAgentCategory, http.MethodPatch, "/agent-categories/"+build.ID,
		`{"name":"revisión"}`, map[string]string{"id": build.ID}); w.Code != http.StatusConflict {
		t.Errorf("rename onto a taken name = %d, want 409", w.Code)
	}

	if w := r.do(r.srv.handleDeleteAgentCategory, http.MethodDelete, "/agent-categories/"+review.ID,
		"", map[string]string{"id": review.ID}); w.Code != http.StatusNoContent {
		t.Fatalf("delete = %d: %s", w.Code, w.Body)
	}
	got := r.list()
	if len(got.Categories) != 1 || got.Categories[0].Name != "Código" {
		t.Fatalf("after delete = %+v", got.Categories)
	}
	if _, filed := got.Agents["reviewer"]; filed || got.Agents["dev"] != build.ID {
		t.Fatalf("deleting a category leaves its agents without one and keeps the rest: %v", got.Agents)
	}

	if code := set("dev", ""); code != http.StatusNoContent {
		t.Fatalf("unfile dev = %d", code)
	}
	if got := r.list().Agents; len(got) != 0 {
		t.Fatalf("after unfiling = %v", got)
	}

	other := r.ws
	r.ws = "ws-other"
	if got := r.list(); len(got.Categories) != 0 {
		t.Fatalf("another workspace sees %s's categories: %+v", other, got.Categories)
	}
}
