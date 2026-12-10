package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/evidence"
)

// A project that has its Sandbox but cannot start it must not read "the project has no Sandbox": the
// candidate says what its Entornos card says.
func TestMainNotRunWhyMatchesTheEnvironmentsCard(t *testing.T) {
	ready := &evidence.SandboxInfo{Available: true}
	cases := []struct {
		name     string
		envErr   error
		canQueue bool
		info     *evidence.SandboxInfo
		want     string
	}{
		{"no sandbox environment", apperr.NotFound("evidence.errors.project_not_found"), true, nil, evidence.MainWhyNoSandbox},
		{"environment read failed", errors.New("db down"), true, nil, evidence.MainWhySandboxUnavailable},
		{"no init script", nil, true, &evidence.SandboxInfo{Reason: evidence.ReasonNoInitScript}, evidence.MainWhyNoInitScript},
		{"no preview port", nil, true, &evidence.SandboxInfo{Reason: evidence.ReasonNoPreviewPort}, evidence.MainWhyNoPreviewPort},
		{"instance without sandboxes", nil, true, &evidence.SandboxInfo{Reason: evidence.ReasonSandboxUnavailable}, evidence.MainWhySandboxUnavailable},
		{"unavailable without a reason", nil, true, &evidence.SandboxInfo{}, evidence.MainWhySandboxUnavailable},
		{"no batch service", nil, false, ready, evidence.MainWhySandboxUnavailable},
		{"ready", nil, true, ready, ""},
	}
	for _, c := range cases {
		if got := mainNotRunWhy(c.envErr, c.canQueue, c.info); got != c.want {
			t.Errorf("%s: mainNotRunWhy = %q, want %q", c.name, got, c.want)
		}
	}
}

// A candidate whose main check did not run is checked again the next time its task reaches Done, with
// the Sandbox as it is now: the "no Sandbox" it was given before the project's Sandbox counted stops
// contradicting the Entornos card. Running it again neither copies the candidate nor touches one whose
// check is queued.
func TestReenteringDoneRechecksCandidatesNotRunOnMain(t *testing.T) {
	srv, h, store := evidenceServer(t)
	token, ws := registerUserInWorkspace(t, h, "owner@example.com", "Owner", "")
	pid := createProject(t, h, token, "shop")
	w := postJSONAuth(t, h, "/tasks", token, map[string]any{"title": "Tip", "project_ids": []string{pid}})
	if w.Code != http.StatusCreated {
		t.Fatalf("create task: %d %s", w.Code, w.Body)
	}
	taskID := decode[struct {
		ID string `json:"id"`
	}](t, w).ID
	src := func(tc, take string) evidence.CandidateSource {
		return evidence.CandidateSource{ProjectID: pid, TestCaseID: tc, TestCaseKey: tc, Title: tc, Take: json.RawMessage(take),
			Runs: []evidence.SourceRun{{Verdict: "pass", RanAt: time.Now(), HasTake: true}}}
	}
	tipTake := `{"version":1,"title":"Tip","base_url":"https://app.example.com","steps":[{"kind":"goto","url":"/tip"},
		{"kind":"fill","target":"Bill","value":"100"},{"kind":"select","target":"Percent","value":"15"},
		{"kind":"click","target":"Split"},{"kind":"verify","case":"total"},{"kind":"verify","case":"per person"}]}`
	created, err := store.UpsertCandidates(t.Context(), ws, taskID, []evidence.CandidateSource{src("TC-1", testsLoginTake),
		src("TC-2", tipTake)})
	if err != nil || len(created) != 2 {
		t.Fatalf("candidates: %d %v", len(created), err)
	}
	stale, queued := created[0], created[1]
	if err = store.MarkMainNotRun(t.Context(), []string{stale.ID}, evidence.MainWhyNoSandbox); err != nil {
		t.Fatal(err)
	}
	if err = store.MarkMainPending(t.Context(), []string{queued.ID}, "b1"); err != nil {
		t.Fatal(err)
	}

	check, err := srv.withUncheckedOnMain(t.Context(), ws, taskID, []evidence.Candidate{stale})
	if err != nil || len(check) != 1 || check[0].ID != stale.ID {
		t.Fatalf("candidates to check: %+v %v", check, err)
	}
	if err = srv.generateCandidates(t.Context(), taskID); err != nil {
		t.Fatal(err)
	}
	var n int
	if err = store.DB().QueryRow(`SELECT COUNT(*) FROM evidence_candidates WHERE task_id = $1`, taskID).Scan(&n); err != nil || n != 2 {
		t.Fatalf("candidates after Done again: %d %v", n, err)
	}
	got, err := store.GetCandidateRow(t.Context(), ws, stale.ID)
	if err != nil {
		t.Fatal(err)
	}
	if why, _ := got.ReasonArgs["why"].(string); got.MainResult != evidence.MainNotRun || why == "" || why == evidence.MainWhyNoSandbox {
		t.Fatalf("stale candidate after Done again: result %q why %q", got.MainResult, why)
	}
	if got, err = store.GetCandidateRow(t.Context(), ws, queued.ID); err != nil || got.MainResult != evidence.MainPending || got.MainBatchID != "b1" {
		t.Fatalf("queued candidate: %+v %v", got, err)
	}
}
