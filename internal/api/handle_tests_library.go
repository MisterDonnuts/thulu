package api

import (
	"context"
	"net/http"
	"time"

	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/task"
)

// Biblioteca, case page, accounts and the task tab's links.

func (s *Server) handleTestsLibrary(w http.ResponseWriter, r *http.Request) {
	ws, projectID, ok := s.testsProject(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	out, err := s.evidenceStore.Library(r.Context(), ws, projectID, q.Get("filter"), q.Get("q"))
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleTestsCasePage(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	page, err := s.evidenceStore.CasePage(r.Context(), ws, r.PathValue("case"), q.Get("environment_id"), q.Get("run_id"))
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, page)
}

// accountRequestTask: Key is the task's name as testsTaskName writes it, its key else its title.
type accountRequestTask struct {
	ID      string `json:"id"`
	Key     string `json:"key"`
	BoardID string `json:"board_id"`
}

type accountRequest struct {
	Label     string               `json:"label"`
	Kind      string               `json:"kind"`
	Times     int                  `json:"times"`
	LastAt    string               `json:"last_at"`
	Tasks     []accountRequestTask `json:"tasks"`
	Secrets   []string             `json:"secrets"`
	Enabled   bool                 `json:"enabled"`
	EnabledOn []string             `json:"enabled_on"`
}

func (s *Server) handleTestsAccountRequests(w http.ResponseWriter, r *http.Request) {
	ws, projectID, ok := s.testsProject(w, r)
	if !ok {
		return
	}
	out := []accountRequest{}
	if s.taskStore != nil && projectID != "" {
		needs, err := s.taskStore.ProjectAccountNeeds(r.Context(), ws, projectID)
		if err != nil {
			writeEvidenceErr(w, r, err)
			return
		}
		envs, err := s.evidenceStore.ListEnvironments(r.Context(), ws, projectID)
		if err != nil {
			writeEvidenceErr(w, r, err)
			return
		}
		for i := range needs {
			out = append(out, s.accountRequest(r.Context(), &needs[i], envs))
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"requests": out, "credentials_url": "/credentials/"})
}

func (s *Server) accountRequest(ctx context.Context, n *task.AccountNeed, envs []evidence.Environment) accountRequest {
	a := accountRequest{Label: n.Label, Kind: n.Kind, Times: n.Times, LastAt: n.LastAt.UTC().Format(time.RFC3339),
		Tasks: []accountRequestTask{}, Secrets: n.Secrets, EnabledOn: envsWithSecrets(envs, n.Secrets)}
	for _, t := range n.Tasks {
		a.Tasks = append(a.Tasks, accountRequestTask{ID: t.ID, Key: s.testsTaskNameOf(ctx, t.ID), BoardID: t.BoardID})
	}
	a.Enabled = len(a.EnabledOn) > 0
	return a
}

// envsWithSecrets: ids of the environments that have every secret named; a Sandbox with no secrets
// does not count. Empty when no secret is named.
func envsWithSecrets(envs []evidence.Environment, secrets []string) []string {
	out := []string{}
	if len(secrets) == 0 {
		return out
	}
	for i := range envs {
		if envs[i].Kind == evidence.KindSandbox && len(envs[i].SecretNames) == 0 {
			continue
		}
		if hasAll(envs[i].SecretNames, secrets) {
			out = append(out, envs[i].ID)
		}
	}
	return out
}

func hasAll(have, want []string) bool {
	set := map[string]bool{}
	for _, h := range have {
		set[h] = true
	}
	for _, x := range want {
		if !set[x] {
			return false
		}
	}
	return true
}

func (s *Server) handleTestsTaskLibrary(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	t, ok := s.taskRowForCaller(w, r, r.PathValue("id"))
	if !ok {
		return
	}
	if t.WorkspaceID != ws {
		writeErrKey(w, r, http.StatusNotFound, "api.evidence.errors.task_not_found", "id", t.ID)
		return
	}
	links, err := s.evidenceStore.TaskLibraryLinks(r.Context(), ws, t.ID)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"links": links})
}
