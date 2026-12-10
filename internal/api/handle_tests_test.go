package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	stagepkg "github.com/MisterDonnuts/thulu/internal/stage"
	"github.com/MisterDonnuts/thulu/internal/task"
	"github.com/MisterDonnuts/thulu/internal/types"
)

const testsLoginTake = `{"version":1,"title":"Login","base_url":"https://app.example.com","steps":[{"kind":"goto","url":"/login"},
	{"kind":"fill","target":"Email","value":"a"},{"kind":"click","target":"Sign in"},{"kind":"verify","case":"welcome"}]}`

func doAuth(t *testing.T, h http.Handler, method, path, token string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var raw []byte
	if body != nil {
		raw, _ = json.Marshal(body)
	}
	r := httptest.NewRequest(method, path, bytes.NewReader(raw))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestTestsRoutesRolesAndPersons(t *testing.T) {
	srv, h, store := evidenceServer(t)
	token, ws := registerUserInWorkspace(t, h, "owner@example.com", "Owner", "")
	pid := createProject(t, h, token, "shop")
	viewer := mintKey(t, srv, ws, auth.RoleViewer, auth.PermAll)
	dev := mintKey(t, srv, ws, auth.RoleDeveloper, auth.PermAll)
	base := "/evidence/projects/" + pid

	for _, path := range []string{"/evidence/projects", base + "/summary", base + "/library", base + "/collections",
		base + "/features", base + "/candidates", base + "/account-requests"} {
		if w := keyDo(t, h, http.MethodGet, path, viewer, nil); w.Code != http.StatusOK {
			t.Fatalf("viewer GET %s: %d %s", path, w.Code, w.Body)
		}
	}
	list := decode[struct {
		Collections []evidence.Collection `json:"collections"`
	}](t, keyDo(t, h, http.MethodGet, base+"/collections?tz=America/Montevideo", viewer, nil))
	if len(list.Collections) != 2 || list.Collections[0].Can.Edit.Allowed {
		t.Fatalf("seeded list for a viewer: %+v", list.Collections)
	}
	if w := keyDo(t, h, http.MethodPost, base+"/collections", viewer, map[string]any{"name": "x"}); w.Code != http.StatusForbidden {
		t.Fatalf("viewer creates a collection: %d", w.Code)
	}
	w := keyDo(t, h, http.MethodPost, base+"/collections", dev, map[string]any{"name": "Login",
		"trigger": "schedule", "schedule_preset": map[string]string{"days": "weekdays", "time": "06:00"}})
	if w.Code != http.StatusCreated {
		t.Fatalf("developer creates a collection: %d %s", w.Code, w.Body)
	}
	col := decode[evidence.Collection](t, w)
	if col.Schedule != "0 6 * * 1-5" || col.Can.Delete.Allowed {
		t.Fatalf("created: %+v", col)
	}
	if w = keyDo(t, h, http.MethodPatch, "/evidence/collections/"+col.ID, dev, map[string]any{"name": "y"}); w.Code != http.StatusBadRequest {
		t.Fatalf("patch without version: %d %s", w.Code, w.Body)
	}
	if w = keyDo(t, h, http.MethodPatch, "/evidence/collections/"+col.ID, dev, map[string]any{"name": "y", "version": col.Version}); w.Code != http.StatusOK {
		t.Fatalf("patch: %d %s", w.Code, w.Body)
	}
	if w = keyDo(t, h, http.MethodPatch, "/evidence/collections/"+col.ID, dev, map[string]any{"name": "z", "version": col.Version}); w.Code != http.StatusConflict ||
		errCode(t, w) != "evidence.errors.collection_changed" {
		t.Fatalf("stale version: %d %s", w.Code, w.Body)
	}
	if w = keyDo(t, h, http.MethodPost, "/evidence/collections/"+col.ID+"/run", dev, map[string]any{}); w.Code != http.StatusPreconditionFailed {
		t.Fatalf("run with nowhere to run: %d %s", w.Code, w.Body)
	}
	if w = keyDo(t, h, http.MethodPost, base+"/collections", dev, map[string]any{"name": "t", "trigger": "task"}); w.Code != http.StatusBadRequest {
		t.Fatalf("trigger task: %d %s", w.Code, w.Body)
	}
	if w = keyDo(t, h, http.MethodDelete, "/evidence/collections/"+col.ID, dev, nil); w.Code != http.StatusForbidden {
		t.Fatalf("an API key deleted a collection: %d %s", w.Code, w.Body)
	}
	if w = doAuth(t, h, http.MethodDelete, "/evidence/collections/"+col.ID, token, nil); w.Code != http.StatusNoContent {
		t.Fatalf("a person deletes a collection: %d %s", w.Code, w.Body)
	}

	created, err := store.UpsertCandidates(t.Context(), ws, "t1", []evidence.CandidateSource{{ProjectID: pid, TestCaseID: "tc1",
		TestCaseKey: "TC-1", Title: "Login", Take: json.RawMessage(testsLoginTake),
		Runs: []evidence.SourceRun{{Verdict: "pass", RanAt: time.Now(), HasTake: true}}}})
	if err != nil || len(created) != 1 {
		t.Fatalf("candidate: %v", err)
	}
	cand := created[0]
	if w = keyDo(t, h, http.MethodGet, "/evidence/candidates/"+cand.ID, viewer, nil); w.Code != http.StatusOK {
		t.Fatalf("candidate detail: %d %s", w.Code, w.Body)
	}
	if w = keyDo(t, h, http.MethodPost, "/evidence/candidates/"+cand.ID+"/decide", dev, map[string]any{"action": "approve"}); w.Code != http.StatusForbidden {
		t.Fatalf("an API key decided: %d %s", w.Code, w.Body)
	}
	if w = keyDo(t, h, http.MethodPost, "/evidence/candidates/decide", dev, map[string]any{"ids": []string{cand.ID}, "action": "approve"}); w.Code != http.StatusForbidden {
		t.Fatalf("an API key bulk-decided: %d %s", w.Code, w.Body)
	}
	w = doAuth(t, h, http.MethodPost, "/evidence/candidates/decide", token, map[string]any{"ids": []string{cand.ID, "nope"}, "action": "approve"})
	bulk := decode[struct {
		Results []evidence.BulkResult `json:"results"`
		Summary map[string]int        `json:"summary"`
	}](t, w)
	if w.Code != http.StatusOK || bulk.Summary["added"] != 1 || bulk.Summary["skipped"] != 1 || !bulk.Results[0].OK {
		t.Fatalf("bulk: %d %s", w.Code, w.Body)
	}
	if w = doAuth(t, h, http.MethodPost, "/evidence/candidates/undo", token, map[string]any{"ids": []string{cand.ID}}); w.Code != http.StatusOK {
		t.Fatalf("undo: %d %s", w.Code, w.Body)
	}
	if w = keyDo(t, h, http.MethodGet, "/evidence/cases/"+cand.CaseID+"/page", viewer, nil); w.Code != http.StatusOK {
		t.Fatalf("case page of a staging case: %d %s", w.Code, w.Body)
	}

	if w = keyDo(t, h, http.MethodPost, base+"/features", dev, map[string]any{"name": "Login", "critical": true}); w.Code != http.StatusCreated {
		t.Fatalf("feature: %d %s", w.Code, w.Body)
	}
	f := decode[evidence.Feature](t, w)
	if f.Status != evidence.FeatureProposed || f.Critical {
		t.Fatalf("a key's feature is proposed and not critical: %+v", f)
	}
	if w = keyDo(t, h, http.MethodPatch, "/evidence/features/"+f.ID, dev, map[string]any{"status": "active"}); w.Code != http.StatusForbidden {
		t.Fatalf("a key accepted a feature: %d %s", w.Code, w.Body)
	}
	if w = doAuth(t, h, http.MethodPatch, "/evidence/features/"+f.ID, token, map[string]any{"status": "active"}); w.Code != http.StatusOK {
		t.Fatalf("a person accepts a feature: %d %s", w.Code, w.Body)
	}
}

func TestTestsRoutesStayInTheirWorkspace(t *testing.T) {
	srv, h, store := evidenceServer(t)
	token, ws := registerUserInWorkspace(t, h, "owner@example.com", "Owner", "")
	pid := createProject(t, h, token, "shop")
	_ = srv
	col := decode[evidence.Collection](t, doAuth(t, h, http.MethodPost, "/evidence/projects/"+pid+"/collections", token,
		map[string]any{"name": "Mine"}))
	f := decode[evidence.Feature](t, doAuth(t, h, http.MethodPost, "/evidence/projects/"+pid+"/features", token,
		map[string]any{"name": "Mine"}))
	created, err := store.UpsertCandidates(t.Context(), ws, "t1", []evidence.CandidateSource{{ProjectID: pid, TestCaseID: "tc1",
		TestCaseKey: "TC-1", Title: "Login", Take: json.RawMessage(testsLoginTake),
		Runs: []evidence.SourceRun{{Verdict: "pass", RanAt: time.Now(), HasTake: true}}}})
	if err != nil || len(created) != 1 {
		t.Fatalf("candidate: %v", err)
	}
	other, _ := registerUserInWorkspace(t, h, "intruder@example.com", "Intruder", "")
	for _, call := range []struct{ method, path string }{
		{http.MethodGet, "/evidence/projects/" + pid + "/summary"},
		{http.MethodGet, "/evidence/projects/" + pid + "/library"},
		{http.MethodGet, "/evidence/projects/" + pid + "/collections"},
		{http.MethodGet, "/evidence/collections/" + col.ID},
		{http.MethodPatch, "/evidence/features/" + f.ID},
		{http.MethodGet, "/evidence/candidates/" + created[0].ID},
		{http.MethodPost, "/evidence/candidates/" + created[0].ID + "/decide"},
		{http.MethodGet, "/evidence/cases/" + created[0].CaseID + "/page"},
	} {
		w := doAuth(t, h, call.method, call.path, other, map[string]any{"action": "approve", "name": "x"})
		if w.Code != http.StatusNotFound {
			t.Errorf("%s %s from another workspace: %d %s", call.method, call.path, w.Code, w.Body)
		}
	}
}

func TestRunKey_CannotWriteTests(t *testing.T) {
	srv, h, _ := evidenceServer(t)
	token, ws := registerUserInWorkspace(t, h, "qa@example.com", "QA", "")
	pid := createProject(t, h, token, "shop")
	taskID := taskIDFor(t, h, token, "Checkout")
	raw, _, err := srv.authStore.MintRunKey(t.Context(), auth.RunScope{TaskID: taskID, Agent: "developer", Stage: "in_progress"}, ws, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	for _, call := range []scopedCall{
		{http.MethodPost, "/evidence/projects/" + pid + "/collections", map[string]any{"name": "Planted"}},
		{http.MethodPost, "/evidence/projects/" + pid + "/features", map[string]any{"name": "Planted"}},
		{http.MethodPost, "/evidence/collections/membership", map[string]any{"case_ids": []string{"EV-1"}, "add": []string{"x"}}},
	} {
		w := keyDo(t, h, call.method, call.path, raw, call.body)
		if w.Code != http.StatusForbidden {
			t.Errorf("run key %s %s = %d %s", call.method, call.path, w.Code, w.Body)
		}
	}
}

func TestCollectionAlertOpensOneTask(t *testing.T) {
	srv, h, store := evidenceServer(t)
	token, ws := registerUserInWorkspace(t, h, "owner@example.com", "Owner", "")
	pid := createProject(t, h, token, "shop")
	if err := srv.stageAdmin.CreateBoard(t.Context(), stagepkg.BoardInfo{ID: "qa_flow", Label: "QA", WorkspaceID: ws}, []types.StageInfo{
		{ID: "todo", Label: "To do", Color: "#5d6477", Initial: true},
		{ID: "done", Label: "Done", Color: "#3aa667", Terminal: true},
	}); err != nil {
		t.Fatal(err)
	}
	if err := srv.stageAdmin.SetDefaultBoard(t.Context(), "qa_flow"); err != nil {
		t.Fatal(err)
	}
	env := decode[evidence.Environment](t, doAuth(t, h, http.MethodPost, "/evidence/environments", token,
		map[string]any{"name": "Site", "base_url": "https://site.example.com"}))
	c := decode[evidence.Case](t, doAuth(t, h, http.MethodPost, "/evidence/cases", token,
		map[string]any{"title": "Login", "project_id": pid, "take": json.RawMessage(evidenceTake)}))
	col, err := store.CreateCollection(t.Context(), ws, "ana", pid, evidence.CollectionInput{Name: "Smoke",
		EnvironmentIDs: []string{env.ID}, CaseIDs: []string{c.ID}, OnFail: evidence.OnFailTask})
	if err != nil {
		t.Fatal(err)
	}
	b := &evidence.Batch{ID: "b1", WorkspaceID: ws, CollectionID: col.ID, EnvironmentID: env.ID, EnvironmentLabel: "Site",
		Failed: 1, Total: 1}
	srv.collectionAlert(t.Context(), b)
	first := store.CollectionAlert(t.Context(), col.ID, env.ID)
	if first == "" {
		t.Fatal("no task opened")
	}
	srv.collectionAlert(t.Context(), b)
	if again := store.CollectionAlert(t.Context(), col.ID, env.ID); again != first {
		t.Fatalf("a second failure opened another task: %s vs %s", again, first)
	}
	comments, err := srv.taskStore.ListComments(t.Context(), first)
	if err != nil || len(comments) == 0 {
		t.Fatalf("no note on the open task: %v %v", comments, err)
	}
	b.Failed = 0
	srv.collectionAlert(t.Context(), b)
}

func TestCaseFromTaskRefusesASecondCopy(t *testing.T) {
	srv, h, _ := evidenceServer(t)
	token, _ := registerUserInWorkspace(t, h, "owner@example.com", "Owner", "")
	pid := createProject(t, h, token, "shop")
	taskID := taskIDFor(t, h, token, "Checkout")
	tcs, err := srv.taskStore.AddTestCases(t.Context(), taskID, "ana", []task.TestCase{{Key: "TC-1", Title: "Pay"}})
	if err != nil || len(tcs) != 1 {
		t.Fatalf("test case: %v", err)
	}
	body := map[string]any{"task_id": taskID, "case": "TC-1"}
	if w := postJSONAuth(t, h, "/evidence/cases/from-task", token, map[string]any{"task_id": taskID, "case": "TC-1",
		"project_id": pid}); w.Code != http.StatusBadRequest || errCode(t, w) != "api.evidence.errors.project_not_of_task" {
		t.Fatalf("project the task is not in: %d %s", w.Code, w.Body)
	}
	w := postJSONAuth(t, h, "/evidence/cases/from-task", token, body)
	if w.Code != http.StatusCreated {
		t.Fatalf("first copy: %d %s", w.Code, w.Body)
	}
	c := decode[evidence.Case](t, w)
	if c.SourceTestCaseID != tcs[0].ID {
		t.Fatalf("source test case: %+v", c)
	}
	if w = postJSONAuth(t, h, "/evidence/cases/from-task", token, body); w.Code != http.StatusConflict ||
		errCode(t, w) != "evidence.errors.case_from_task_exists" {
		t.Fatalf("second copy: %d %s", w.Code, w.Body)
	}
}
