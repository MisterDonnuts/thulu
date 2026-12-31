package api

import (
	"context"
	"net/http"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/task"
)

func (s *Server) registerFlowRoutes(mux *http.ServeMux, rr roleGate) {
	mux.HandleFunc("GET /evidence/projects/{project}/flows", rr(auth.RoleViewer, s.handleListFlows))
	mux.HandleFunc("POST /evidence/projects/{project}/flows", rr(auth.RoleDeveloper, s.handleCreateFlow))
	mux.HandleFunc("POST /evidence/projects/{project}/flows/induce", rr(auth.RoleDeveloper, s.handleInduceFlows))
	mux.HandleFunc("GET /evidence/flows/{id}", rr(auth.RoleViewer, s.handleGetFlow))
	mux.HandleFunc("GET /evidence/flows/{id}/versions", rr(auth.RoleViewer, s.handleFlowVersions))
	mux.HandleFunc("PATCH /evidence/flows/{id}", rr(auth.RoleDeveloper, s.handleUpdateFlow))
	mux.HandleFunc("POST /evidence/flows/{id}/decide", rr(auth.RoleDeveloper, s.handleDecideFlow))
	mux.HandleFunc("GET /evidence/tasks/{id}/flows", rr(auth.RoleViewer, s.handleTaskFlows))
}

func (s *Server) handleListFlows(w http.ResponseWriter, r *http.Request) {
	ws, projectID, ok := s.testsProject(w, r)
	if !ok {
		return
	}
	flows, err := s.evidenceStore.ListFlows(r.Context(), ws, projectID)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"flows": flows})
}

func (s *Server) handleCreateFlow(w http.ResponseWriter, r *http.Request) {
	ws, projectID, ok := s.testsProject(w, r)
	if !ok {
		return
	}
	author, ok := requireCredentialAuthor(w, r)
	if !ok {
		return
	}
	var in evidence.FlowInput
	if !decodeBody(w, r, &in) {
		return
	}
	f, err := s.evidenceStore.CreateFlow(r.Context(), ws, projectID, author, in)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, f)
}

func (s *Server) handleInduceFlows(w http.ResponseWriter, r *http.Request) {
	ws, projectID, ok := s.testsProject(w, r)
	if !ok {
		return
	}
	author, ok := requireCredentialAuthor(w, r)
	if !ok {
		return
	}
	proposed, err := s.evidenceStore.InduceFlows(r.Context(), ws, projectID, author)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"proposed": proposed})
}

func (s *Server) reinduceFlows(ctx context.Context, ws, projectID string) {
	if projectID == "" {
		return
	}
	_, err := s.evidenceStore.InduceFlows(ctx, ws, projectID, evidence.FlowInduced)
	logx.Warn(err, "api.evidence.log.induce_flows_failed", "project", projectID)
}

func (s *Server) handleGetFlow(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	f, err := s.evidenceStore.GetFlow(r.Context(), ws, r.PathValue("id"))
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, f)
}

func (s *Server) handleFlowVersions(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	versions, err := s.evidenceStore.FlowVersions(r.Context(), ws, r.PathValue("id"))
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"versions": versions})
}

func (s *Server) handleUpdateFlow(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	author, ok := requireCredentialAuthor(w, r)
	if !ok {
		return
	}
	var in evidence.FlowInput
	if !decodeBody(w, r, &in) {
		return
	}
	f, err := s.evidenceStore.UpdateFlow(r.Context(), ws, r.PathValue("id"), author, in)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, f)
}

func (s *Server) handleDecideFlow(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	author, ok := requirePerson(w, r, "api.evidence.labels.person_flow")
	if !ok {
		return
	}
	var body struct {
		Approve bool `json:"approve"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	f, err := s.evidenceStore.DecideFlow(r.Context(), ws, r.PathValue("id"), author.Name, body.Approve)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, f)
}

func (s *Server) handleTaskFlows(w http.ResponseWriter, r *http.Request) {
	ws, t, ok := s.evidenceTask(w, r)
	if !ok {
		return
	}
	flows, err := s.taskFlows(r.Context(), ws, t)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	if url := r.URL.Query().Get("url"); url != "" {
		flows = evidence.FlowsAt(flows, url)
	}
	lib, err := s.evidenceStore.RunnerLibrary(r.Context(), ws, firstProject(t))
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"flows": flows, "library": lib})
}

func (s *Server) taskFlows(ctx context.Context, ws string, t *task.Task) ([]evidence.Flow, error) {
	if s.evidenceStore == nil {
		return nil, nil
	}
	return s.evidenceStore.ActiveFlows(ctx, ws, firstProject(t))
}

func firstProject(t *task.Task) string {
	if len(t.ProjectIDs) == 0 {
		return ""
	}
	return t.ProjectIDs[0]
}

func (s *Server) evidenceTask(w http.ResponseWriter, r *http.Request) (string, *task.Task, bool) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return "", nil, false
	}
	t, ok := s.taskRowForCaller(w, r, r.PathValue("id"))
	if !ok {
		return "", nil, false
	}
	if t.WorkspaceID != ws {
		writeErrKey(w, r, http.StatusNotFound, "api.evidence.errors.task_not_found", "id", t.ID)
		return "", nil, false
	}
	return ws, t, true
}
