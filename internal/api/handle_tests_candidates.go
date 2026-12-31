package api

import (
	"net/http"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/evidence"
)

type candidateTask struct {
	ID       string  `json:"id"`
	BoardID  string  `json:"board_id"`
	Key      string  `json:"key"`
	Title    string  `json:"title"`
	MergedAt *string `json:"merged_at"`
}

type candidateGroup struct {
	Task       candidateTask           `json:"task"`
	Candidates []evidence.CandidateRow `json:"candidates"`
}

func (s *Server) handleListTestsCandidates(w http.ResponseWriter, r *http.Request) {
	ws, projectID, ok := s.testsProject(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	since := time.Now().Add(-24 * time.Hour)
	if raw := q.Get("since"); raw != "" {
		if t, err := time.Parse(time.RFC3339, raw); err == nil {
			since = t
		}
	}
	groups, counts, err := s.evidenceStore.ListCandidates(r.Context(), ws, projectID, q.Get("state"), since)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	out := make([]candidateGroup, 0, len(groups))
	for _, g := range groups {
		ct := candidateTask{ID: g.TaskID}
		if s.taskStore != nil {
			if t, terr := s.taskStore.GetRow(r.Context(), g.TaskID); terr == nil && t != nil {
				ct.BoardID, ct.Key, ct.Title = t.BoardID, taskKeyOf(t), t.Title
			}
		}
		if !g.MergedAt.IsZero() {
			at := g.MergedAt.UTC().Format(time.RFC3339)
			ct.MergedAt = &at
		}
		out = append(out, candidateGroup{Task: ct, Candidates: g.Candidates})
	}
	writeJSON(w, http.StatusOK, map[string]any{"groups": out, "counts": counts})
}

type stepsText struct {
	Steps         string `json:"steps"`
	Expected      string `json:"expected"`
	Preconditions string `json:"preconditions"`
}

func (s *Server) handleGetTestsCandidate(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	d, c, err := s.evidenceStore.CandidateDetail(r.Context(), ws, r.PathValue("id"))
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	out := map[string]any{"candidate": d, "page": nil, "steps_text": nil}
	if c.CaseID != "" {
		page, perr := s.evidenceStore.CasePage(r.Context(), ws, c.CaseID, "", "")
		if perr != nil && apperr.KindOf(perr) != apperr.KindNotFound {
			writeEvidenceErr(w, r, perr)
			return
		}
		if page != nil {
			out["page"] = page
		}
	} else if s.taskStore != nil {
		if tc, terr := s.taskStore.GetTestCase(r.Context(), c.TaskID, c.TestCaseID); terr == nil {
			out["steps_text"] = stepsText{Steps: tc.Steps, Expected: tc.Expected, Preconditions: tc.Preconditions}
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleDecideTestsCandidate(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	author, ok := requirePerson(w, r, "api.evidence.labels.person_decide")
	if !ok {
		return
	}
	var d evidence.Decision
	if !decodeBody(w, r, &d) {
		return
	}
	d.ByPerson = true
	res, err := s.evidenceStore.DecideCandidate(r.Context(), ws, r.PathValue("id"), author.Name, d)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	if res.Case != nil {
		if c, cerr := s.evidenceStore.GetCase(r.Context(), ws, res.Case.ID, false); cerr == nil {
			s.reinduceFlows(r.Context(), ws, c.ProjectID)
		}
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleBulkDecideTestsCandidates(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	author, ok := requirePerson(w, r, "api.evidence.labels.person_decide")
	if !ok {
		return
	}
	var body struct {
		IDs    []string `json:"ids"`
		Action string   `json:"action"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if body.Action != evidence.ActionApprove && body.Action != evidence.ActionDiscard {
		writeEvidenceErr(w, r, apperr.Invalid("evidence.errors.decision_invalid", "action", body.Action))
		return
	}
	results := []evidence.BulkResult{}
	grew := map[string]bool{}
	summary := map[string]int{"added": 0, "merged": 0, "discarded": 0, "skipped": 0}
	for _, id := range body.IDs {
		c, err := s.evidenceStore.GetCandidateRow(r.Context(), ws, id)
		if err != nil {
			results = append(results, bulkFailure(r, id, err))
			summary["skipped"]++
			continue
		}
		action, ok := evidence.BulkAction(body.Action, c.Suggestion)
		if !ok {
			results = append(results, bulkFailure(r, id, apperr.Conflict("evidence.errors.candidate_no_recording")))
			summary["skipped"]++
			continue
		}
		res, err := s.evidenceStore.DecideCandidate(r.Context(), ws, id, author.Name, evidence.Decision{Action: action, ByPerson: true})
		if err != nil {
			results = append(results, bulkFailure(r, id, err))
			summary["skipped"]++
			continue
		}
		results = append(results, evidence.BulkResult{ID: id, OK: true, Action: action, Case: res.Case})
		if res.Case != nil {
			grew[c.ProjectID] = true
		}
		switch action {
		case evidence.ActionMerge:
			summary["merged"]++
		case evidence.ActionDiscard:
			summary["discarded"]++
		default:
			summary["added"]++
		}
	}
	for projectID := range grew {
		s.reinduceFlows(r.Context(), ws, projectID)
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results, "summary": summary})
}

func bulkFailure(r *http.Request, id string, err error) evidence.BulkResult {
	return evidence.BulkResult{ID: id, Code: apperr.Code(err), Error: apperr.LocalizeCtx(r.Context(), err)}
}

func (s *Server) handleUndoTestsCandidates(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	if _, ok := requirePerson(w, r, "api.evidence.labels.person_decide"); !ok {
		return
	}
	var body struct {
		IDs []string `json:"ids"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	results := []evidence.BulkResult{}
	now := time.Now()
	for _, id := range body.IDs {
		if err := s.evidenceStore.UndoCandidate(r.Context(), ws, id, now); err != nil {
			results = append(results, bulkFailure(r, id, err))
			continue
		}
		results = append(results, evidence.BulkResult{ID: id, OK: true})
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}
