package api

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/evidence"
)

func TestFlowRoutes(t *testing.T) {
	srv, h, store, token, _, taskID := newLibraryTask(t)
	tk, err := srv.taskStore.GetRow(t.Context(), taskID)
	if err != nil {
		t.Fatal(err)
	}
	pid := tk.ProjectIDs[0]
	steps := []map[string]any{{"kind": "fill", "target": "Quantity", "value": "{{qty}}"}, {"kind": "click", "target": "Add"}}
	w := postJSONAuth(t, h, "/evidence/projects/"+pid+"/flows", token, map[string]any{"name": "add-to-cart",
		"params": []string{"qty"}, "start_path": "/products/:id", "steps": steps})
	if w.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", w.Code, w.Body)
	}
	f := decode[evidence.Flow](t, w)

	w = doAuth(t, h, http.MethodPatch, "/evidence/flows/"+f.ID, token, map[string]any{"description": "Adds the product"})
	if w.Code != http.StatusOK || decode[evidence.Flow](t, w).Version != 2 {
		t.Fatalf("update: %d %s", w.Code, w.Body)
	}
	w = doAuth(t, h, http.MethodGet, "/evidence/flows/"+f.ID+"/versions", token, nil)
	if w.Code != http.StatusOK || len(decode[struct {
		Versions []evidence.FlowVersion `json:"versions"`
	}](t, w).Versions) != 2 {
		t.Fatalf("versions: %d %s", w.Code, w.Body)
	}

	w = doAuth(t, h, http.MethodGet, "/evidence/tasks/"+taskID+"/flows?url=https://shop.example.com/products/9", token, nil)
	got := decode[struct {
		Flows   []evidence.Flow `json:"flows"`
		Library json.RawMessage `json:"library"`
	}](t, w)
	if w.Code != http.StatusOK || len(got.Flows) != 1 || len(got.Library) == 0 {
		t.Fatalf("task flows: %d %s", w.Code, w.Body)
	}
	w = doAuth(t, h, http.MethodGet, "/evidence/tasks/"+taskID+"/flows?url=https://shop.example.com/cart", token, nil)
	if len(decode[struct {
		Flows []evidence.Flow `json:"flows"`
	}](t, w).Flows) != 0 {
		t.Fatalf("a flow that needs another page is not offered: %s", w.Body)
	}

	w = postJSONAuth(t, h, "/evidence/flows/"+f.ID+"/decide", token, map[string]any{"approve": true})
	if w.Code != http.StatusConflict {
		t.Fatalf("an active flow is not decided again: %d %s", w.Code, w.Body)
	}
	w = postJSONAuth(t, h, "/evidence/projects/"+pid+"/flows/induce", token, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("induce: %d %s", w.Code, w.Body)
	}
	if _, err = store.GetFlow(t.Context(), "another", f.ID); err == nil {
		t.Fatal("a flow is read from its workspace only")
	}
}
