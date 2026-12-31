package api

import (
	"net/http"

	"github.com/MisterDonnuts/thulu/internal/agentstore"
	"github.com/MisterDonnuts/thulu/internal/apperr"
)

func (s *Server) categoryStore(w http.ResponseWriter, r *http.Request) (*agentstore.Store, string, bool) {
	store, tenant, ok := s.workspaceStore(w, r)
	if ok && store == nil {
		writeErrKey(w, r, http.StatusServiceUnavailable, "api.agents.errors.categories_unavailable")
		return nil, "", false
	}
	return store, tenant, ok
}

func (s *Server) handleListAgentCategories(w http.ResponseWriter, r *http.Request) {
	store, tenant, ok := s.categoryStore(w, r)
	if !ok {
		return
	}
	out, err := store.ListCategories(r.Context(), tenant)
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

type categoryNameBody struct {
	Name string `json:"name"`
}

func (s *Server) handleCreateAgentCategory(w http.ResponseWriter, r *http.Request) {
	store, tenant, ok := s.categoryStore(w, r)
	if !ok {
		return
	}
	var body categoryNameBody
	if !decodeBody(w, r, &body) {
		return
	}
	c, err := store.CreateCategory(r.Context(), tenant, body.Name)
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	writeJSON(w, http.StatusCreated, c)
}

func (s *Server) handleRenameAgentCategory(w http.ResponseWriter, r *http.Request) {
	store, tenant, ok := s.categoryStore(w, r)
	if !ok {
		return
	}
	var body categoryNameBody
	if !decodeBody(w, r, &body) {
		return
	}
	if err := store.RenameCategory(r.Context(), tenant, r.PathValue("id"), body.Name); err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleDeleteAgentCategory(w http.ResponseWriter, r *http.Request) {
	store, tenant, ok := s.categoryStore(w, r)
	if !ok {
		return
	}
	if err := store.DeleteCategory(r.Context(), tenant, r.PathValue("id")); err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleReorderAgentCategories(w http.ResponseWriter, r *http.Request) {
	store, tenant, ok := s.categoryStore(w, r)
	if !ok {
		return
	}
	var body struct {
		IDs []string `json:"ids"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if err := store.ReorderCategories(r.Context(), tenant, body.IDs); err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleSetAgentCategory(w http.ResponseWriter, r *http.Request) {
	store, tenant, ok := s.categoryStore(w, r)
	if !ok {
		return
	}
	var body struct {
		CategoryID string `json:"category_id"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if err := store.SetAgentCategory(r.Context(), tenant, r.PathValue("name"), body.CategoryID); err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
