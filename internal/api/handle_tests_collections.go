package api

import (
	"net/http"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/i18n"
)

// Colecciones and membership (docs/evidence.md, Collections).

func (s *Server) decorateCollections(r *http.Request, cols []evidence.Collection) {
	can := evidence.CollectionPermissions(callerRole(r), byPerson(r))
	for i := range cols {
		cols[i].Can = can
	}
}

// testsService is the evidence service, or one over the store alone when the daemon runs none
// (tests): batches are queued and wait for a runner.
func (s *Server) testsService() *evidence.Service {
	if s.evidenceSvc != nil {
		return s.evidenceSvc
	}
	return &evidence.Service{Store: s.evidenceStore, IsProduction: s.evidenceEnvIsProduction}
}

func (s *Server) handleListTestsCollections(w http.ResponseWriter, r *http.Request) {
	ws, projectID, ok := s.testsProject(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	if err := s.evidenceStore.EnsureDefaultCollections(ctx, ws, projectID, r.URL.Query().Get("tz"), i18n.RequestLocale(r)); err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	cols, err := s.evidenceStore.ListCollections(ctx, ws, projectID)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	envs, err := s.evidenceStore.TargetEnvironments(ctx, ws, projectID)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	s.decorateCollections(r, cols)
	writeJSON(w, http.StatusOK, map[string]any{"collections": cols, "environments": envs})
}

// testsCollection loads a collection of the caller's workspace.
func (s *Server) testsCollection(w http.ResponseWriter, r *http.Request) (string, *evidence.Collection, bool) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return "", nil, false
	}
	c, err := s.evidenceStore.GetCollection(r.Context(), ws, r.PathValue("id"))
	if err != nil {
		writeEvidenceErr(w, r, err)
		return "", nil, false
	}
	return ws, c, true
}

func (s *Server) handleGetTestsCollection(w http.ResponseWriter, r *http.Request) {
	ws, c, ok := s.testsCollection(w, r)
	if !ok {
		return
	}
	cases, err := s.evidenceStore.CollectionCases(r.Context(), ws, c)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	c.Cases = cases
	one := []evidence.Collection{*c}
	s.decorateCollections(r, one)
	writeJSON(w, http.StatusOK, one[0])
}

func (s *Server) handleCreateTestsCollection(w http.ResponseWriter, r *http.Request) {
	ws, projectID, ok := s.testsProject(w, r)
	if !ok {
		return
	}
	author, ok := requireCredentialAuthor(w, r)
	if !ok {
		return
	}
	var in evidence.CollectionInput
	if !decodeBody(w, r, &in) {
		return
	}
	c, err := s.evidenceStore.CreateCollection(r.Context(), ws, author, projectID, in)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	one := []evidence.Collection{*c}
	s.decorateCollections(r, one)
	writeJSON(w, http.StatusCreated, one[0])
}

func (s *Server) handleUpdateTestsCollection(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	author, ok := requireCredentialAuthor(w, r)
	if !ok {
		return
	}
	var body struct {
		evidence.CollectionPatch
		Version *int `json:"version"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if body.Version == nil {
		writeEvidenceErr(w, r, apperr.Invalid("evidence.errors.collection_version_required"))
		return
	}
	c, err := s.evidenceStore.UpdateCollection(r.Context(), ws, r.PathValue("id"), author, *body.Version, body.CollectionPatch)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	one := []evidence.Collection{*c}
	s.decorateCollections(r, one)
	writeJSON(w, http.StatusOK, one[0])
}

func (s *Server) handleDeleteTestsCollection(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	if _, ok := requirePerson(w, r, "api.evidence.labels.person_delete_collection"); !ok {
		return
	}
	if err := s.evidenceStore.DeleteCollection(r.Context(), ws, r.PathValue("id")); err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type skippedEnv struct {
	Environment evidence.EnvRef `json:"environment"`
	Error       string          `json:"error"`
	Code        string          `json:"code"`
}

func (s *Server) handleRunTestsCollection(w http.ResponseWriter, r *http.Request) {
	ws, c, ok := s.testsCollection(w, r)
	if !ok {
		return
	}
	author, ok := requireCredentialAuthor(w, r)
	if !ok {
		return
	}
	var body struct {
		EnvironmentIDs []string `json:"environment_ids"`
	}
	if r.ContentLength != 0 && !decodeBody(w, r, &body) {
		return
	}
	if len(body.EnvironmentIDs) == 0 && len(c.EnvironmentIDs) == 0 {
		writeEvidenceErr(w, r, apperr.Precondition("evidence.errors.collection_no_environment"))
		return
	}
	batches, errs := s.testsService().RunCollection(r.Context(), ws, author, c, body.EnvironmentIDs, evidence.TriggerManual,
		author, i18n.RequestLocale(r))
	skipped := []skippedEnv{}
	for _, e := range errs {
		ref := evidence.EnvRef{ID: e.EnvironmentID}
		for _, er := range c.Environments {
			if er.ID == e.EnvironmentID {
				ref = er
			}
		}
		skipped = append(skipped, skippedEnv{Environment: ref, Error: apperr.LocalizeCtx(r.Context(), e.Err), Code: apperr.Code(e.Err)})
	}
	if len(batches) == 0 && len(errs) > 0 {
		writeEvidenceErr(w, r, errs[0].Err)
		return
	}
	if batches == nil {
		batches = []evidence.Batch{}
	}
	writeJSON(w, http.StatusCreated, map[string]any{"batches": batches, "skipped": skipped})
}

func (s *Server) handleTestsMembership(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	author, ok := requireCredentialAuthor(w, r)
	if !ok {
		return
	}
	var body evidence.MembershipRequest
	if !decodeBody(w, r, &body) {
		return
	}
	res, err := s.evidenceStore.SetMembership(r.Context(), ws, author, body.CaseIDs, body.Add, body.Remove)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	s.decorateCollections(r, res.Collections)
	writeJSON(w, http.StatusOK, res)
}
