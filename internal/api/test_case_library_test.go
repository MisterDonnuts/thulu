package api

import (
	"net/http"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/task"
)

func newLibraryTask(t *testing.T) (*Server, http.Handler, *evidence.Store, string, string, string) {
	t.Helper()
	srv, h, store := evidenceServer(t)
	token, ws := registerUserInWorkspace(t, h, "owner@example.com", "Owner", "")
	pid := createProject(t, h, token, "shop")
	w := postJSONAuth(t, h, "/tasks", token, map[string]any{"title": "Checkout", "project_ids": []string{pid}})
	if w.Code != http.StatusCreated {
		t.Fatalf("create task: %d %s", w.Code, w.Body)
	}
	return srv, h, store, token, ws, decode[struct {
		ID string `json:"id"`
	}](t, w).ID
}

func TestTaskTestCasesReuseTheLibrary(t *testing.T) {
	srv, h, store, token, ws, taskID := newLibraryTask(t)
	tk, err := srv.taskStore.GetRow(t.Context(), taskID)
	if err != nil {
		t.Fatal(err)
	}
	pay, err := store.CreateCase(t.Context(), ws, "ana", evidence.Case{Title: "Pagar el carrito con tarjeta",
		Steps: "Abrir el carrito\nPagar con la tarjeta de prueba", ProjectID: tk.ProjectIDs[0]})
	if err != nil {
		t.Fatal(err)
	}

	w := doAuth(t, h, http.MethodGet, "/evidence/tasks/"+taskID+"/library/search?q=tarjeta", token, nil)
	hits := decode[struct {
		Cases []evidence.LibraryHit `json:"cases"`
	}](t, w).Cases
	if w.Code != http.StatusOK || len(hits) != 1 || hits[0].Key != pay.Key {
		t.Fatalf("search: %d %s", w.Code, w.Body)
	}

	w = postJSONAuth(t, h, "/tasks/"+taskID+"/test-cases", token, map[string]any{"cases": []map[string]any{
		{"title": "Pagar el carrito con la tarjeta", "steps": "Abrir carrito y pagar"},
		{"title": "Pago", "library_case_id": pay.Key},
		{"title": "Pago nuevo", "steps": "Pagar con la tarjeta", "reuse": "new"},
	}})
	if w.Code != http.StatusCreated {
		t.Fatalf("add: %d %s", w.Code, w.Body)
	}
	added := decode[[]addedCase](t, w)
	if len(added[0].LibraryMatches) != 1 || added[0].LibraryMatches[0].Key != pay.Key {
		t.Errorf("an unchecked case lists the library case it looks like: %+v", added[0].LibraryMatches)
	}
	if added[1].LibraryCaseID != pay.ID || added[1].Reuse != task.ReuseLibrary || added[1].LibraryMatches != nil {
		t.Errorf("a case taken from the library keeps its id and no matches: %+v", added[1])
	}
	if added[2].LibraryMatches != nil {
		t.Errorf("a case written new after looking gets no matches: %+v", added[2].LibraryMatches)
	}

	w = postJSONAuth(t, h, "/tasks/"+taskID+"/test-cases", token, map[string]any{"title": "x", "library_case_id": "EV-999"})
	if w.Code != http.StatusNotFound {
		t.Fatalf("an unknown library case: %d %s", w.Code, w.Body)
	}

	cases, err := srv.taskStore.ListTestCases(t.Context(), taskID)
	if err != nil {
		t.Fatal(err)
	}
	if ids := casesToReplay(cases); len(ids) != 1 || ids[0] != pay.ID {
		t.Fatalf("cases to replay = %v", ids)
	}
	passed, failed := srv.recordReplays(t.Context(), tk, []evidence.Run{
		{ID: "run-1", CaseID: pay.ID, Status: evidence.RunPass},
		{ID: "run-2", CaseID: "other", Status: evidence.RunFail},
	})
	if passed != 1 || failed != 0 {
		t.Fatalf("recorded %d passed, %d failed", passed, failed)
	}
	cases, err = srv.taskStore.ListTestCases(t.Context(), taskID)
	if err != nil {
		t.Fatal(err)
	}
	if run := lastReplay(&cases[1]); run == nil || run.EvidenceRunID != "run-1" || cases[1].Status != task.TestCasePass {
		t.Fatalf("the replay is on the case: %+v", cases[1])
	}
	if lastReplay(&cases[0]) != nil || allSettled(cases) || len(casesToReplay(cases)) != 0 {
		t.Fatalf("the other cases are still the tester's: %+v", cases)
	}
}

func TestReplayVerdict(t *testing.T) {
	for _, c := range []struct {
		run      evidence.Run
		verdict  string
		observed string
		ok       bool
	}{
		{evidence.Run{Status: evidence.RunPass}, task.TestCasePass, "", true},
		{evidence.Run{Status: evidence.RunFail, Failures: []evidence.Failure{{}, {Label: "Total", Error: "was 10"}}},
			task.TestCaseFail, "Total: was 10", true},
		{evidence.Run{Status: evidence.RunFail, Error: "timeout"}, task.TestCaseFail, "timeout", true},
		{evidence.Run{Status: evidence.RunBlocked}, "", "", false},
		{evidence.Run{Status: evidence.RunError}, "", "", false},
	} {
		v, o, ok := replayVerdict(&c.run)
		if v != c.verdict || o != c.observed || ok != c.ok {
			t.Errorf("%s: got %q %q %v", c.run.Status, v, o, ok)
		}
	}
}
