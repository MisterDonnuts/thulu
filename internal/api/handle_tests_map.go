package api

import (
	"net/http"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/logx"
)

type mapScope func(w http.ResponseWriter, r *http.Request) (ws, projectID string, ok bool)

func (s *Server) registerMapRoutes(mux *http.ServeMux, rr roleGate) {
	for prefix, scope := range map[string]mapScope{
		"/evidence/projects/{project}/map": s.testsProject,
		"/evidence/tasks/{id}/map":         s.taskMapScope,
	} {
		mux.HandleFunc("GET "+prefix, rr(auth.RoleViewer, s.mapOverview(scope)))
		mux.HandleFunc("GET "+prefix+"/screen", rr(auth.RoleViewer, s.mapScreen(scope)))
		mux.HandleFunc("GET "+prefix+"/route", rr(auth.RoleViewer, s.mapRoute(scope)))
		mux.HandleFunc("GET "+prefix+"/coverage", rr(auth.RoleViewer, s.mapCoverage(scope)))
	}
}

func (s *Server) taskMapScope(w http.ResponseWriter, r *http.Request) (string, string, bool) {
	ws, t, ok := s.evidenceTask(w, r)
	if !ok {
		return "", "", false
	}
	return ws, firstProject(t), true
}

func mapContext(r *http.Request) evidence.MapContext {
	q := r.URL.Query()
	return evidence.MapContext{EnvironmentID: q.Get("environment"), Account: q.Get("account")}
}

func (s *Server) mapOverview(scope mapScope) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ws, projectID, ok := scope(w, r)
		if !ok {
			return
		}
		v, err := s.evidenceStore.MapOverview(r.Context(), ws, projectID, mapContext(r))
		writeMapAnswer(w, r, v, err)
	}
}

func (s *Server) mapScreen(scope mapScope) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ws, projectID, ok := scope(w, r)
		if !ok {
			return
		}
		v, err := s.evidenceStore.MapScreen(r.Context(), ws, projectID, r.URL.Query().Get("path"), mapContext(r))
		writeMapAnswer(w, r, v, err)
	}
}

func (s *Server) mapRoute(scope mapScope) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ws, projectID, ok := scope(w, r)
		if !ok {
			return
		}
		q := r.URL.Query()
		steps, err := s.evidenceStore.MapRoute(r.Context(), ws, projectID, q.Get("from"), q.Get("to"))
		writeMapAnswer(w, r, map[string]any{"steps": steps, "found": steps != nil}, err)
	}
}

func (s *Server) mapCoverage(scope mapScope) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ws, projectID, ok := scope(w, r)
		if !ok {
			return
		}
		v, err := s.evidenceStore.MapCoverage(r.Context(), ws, projectID, mapContext(r))
		writeMapAnswer(w, r, v, err)
	}
}

func writeMapAnswer(w http.ResponseWriter, r *http.Request, v any, err error) {
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, v)
}

func (s *Server) recordScreens(r *http.Request, ws, runID string, pages []evidence.PageVisit) {
	err := s.evidenceStore.RecordScreens(r.Context(), ws, runID, pages)
	logx.Warn(err, "api.evidence.log.record_map_failed", "run", runID)
}
