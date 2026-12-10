package api

import (
	"net/http"

	"github.com/MisterDonnuts/thulu/internal/evidence"
)

// Funcionalidades.

func (s *Server) handleListTestsFeatures(w http.ResponseWriter, r *http.Request) {
	ws, projectID, ok := s.testsProject(w, r)
	if !ok {
		return
	}
	feats, err := s.evidenceStore.ListFeatures(r.Context(), ws, projectID)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"features": feats})
}

func (s *Server) handleCreateTestsFeature(w http.ResponseWriter, r *http.Request) {
	ws, projectID, ok := s.testsProject(w, r)
	if !ok {
		return
	}
	author, ok := requireCredentialAuthor(w, r)
	if !ok {
		return
	}
	var body struct {
		Name     string `json:"name"`
		Critical bool   `json:"critical"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	f, err := s.evidenceStore.CreateFeature(r.Context(), ws, author, evidence.Feature{ProjectID: projectID, Name: body.Name,
		Critical: body.Critical}, byPerson(r))
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, f)
}

func (s *Server) handleUpdateTestsFeature(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	var p evidence.FeaturePatch
	if !decodeBody(w, r, &p) {
		return
	}
	// Accepting a proposed feature and marking one critical are a person's call.
	if p.Status != nil || p.Critical != nil {
		if _, ok := requirePerson(w, r, "api.evidence.labels.person_feature"); !ok {
			return
		}
	}
	f, err := s.evidenceStore.UpdateFeature(r.Context(), ws, r.PathValue("id"), p)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, f)
}

func (s *Server) handleDeleteTestsFeature(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	if err := s.evidenceStore.DeleteFeature(r.Context(), ws, r.PathValue("id")); err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
