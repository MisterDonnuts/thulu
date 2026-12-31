package api

import (
	"context"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/task"
)

type addedCase struct {
	task.TestCase
	LibraryMatches []evidence.LibraryHit `json:"library_matches,omitempty"`
}

func (s *Server) resolveLibraryRef(ctx context.Context, t *task.Task, ref *string) error {
	if ref == nil || strings.TrimSpace(*ref) == "" {
		return nil
	}
	notFound := apperr.NotFound("api.tasks.errors.library_case_not_found", "ref", strings.TrimSpace(*ref))
	if s.evidenceStore == nil {
		return notFound
	}
	c, err := s.evidenceStore.GetCase(ctx, t.WorkspaceID, strings.TrimSpace(*ref), false)
	if err != nil || c.State != evidence.StateLibrary || !slices.Contains(t.ProjectIDs, c.ProjectID) {
		return notFound
	}
	*ref = c.ID
	return nil
}

func (s *Server) resolveLibraryRefs(ctx context.Context, t *task.Task, cases []task.TestCase) error {
	for i := range cases {
		if err := s.resolveLibraryRef(ctx, t, &cases[i].LibraryCaseID); err != nil {
			return err
		}
	}
	return nil
}

func (s *Server) withLibraryMatches(ctx context.Context, t *task.Task, cases []task.TestCase) []addedCase {
	out := make([]addedCase, len(cases))
	for i := range cases {
		out[i].TestCase = cases[i]
		if cases[i].Reuse != "" || s.evidenceStore == nil || len(t.ProjectIDs) == 0 {
			continue
		}
		hits, err := s.evidenceStore.SimilarCases(ctx, t.WorkspaceID, t.ProjectIDs, cases[i].Title+"\n"+cases[i].Steps)
		logx.Warn(err, "api.tasks.log.library_matches_failed", "task", t.ID)
		out[i].LibraryMatches = hits
	}
	return out
}

func (s *Server) registerTaskLibraryRoutes(mux *http.ServeMux, rr roleGate) {
	mux.HandleFunc("GET /evidence/tasks/{id}/library", rr(auth.RoleViewer, s.handleTestsTaskLibrary))
	mux.HandleFunc("GET /evidence/tasks/{id}/library/search", rr(auth.RoleViewer, s.handleTaskLibrarySearch))
}

func (s *Server) handleTaskLibrarySearch(w http.ResponseWriter, r *http.Request) {
	ws, t, ok := s.evidenceTask(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	limit, err := strconv.Atoi(q.Get("limit"))
	if err != nil {
		limit = 0
	}
	hits, err := s.evidenceStore.SearchLibrary(r.Context(), ws, t.ProjectIDs, evidence.LibraryQuery{
		Text: q.Get("q"), Feature: q.Get("feature"), URL: q.Get("url"), Limit: limit})
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"cases": hits})
}
