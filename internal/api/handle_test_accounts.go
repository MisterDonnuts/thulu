package api

import (
	"net/http"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/audit"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/i18n"
)

func (s *Server) registerTestAccountRoutes(mux *http.ServeMux, rr roleGate) {
	mux.HandleFunc("GET /evidence/accounts", rr(auth.RoleViewer, s.handleListTestAccounts))
	mux.HandleFunc("POST /evidence/accounts", rr(auth.RoleDeveloper, s.handleCreateTestAccount))
	mux.HandleFunc("PATCH /evidence/accounts/{id}", rr(auth.RoleDeveloper, s.handleUpdateTestAccount))
	mux.HandleFunc("DELETE /evidence/accounts/{id}", rr(auth.RoleDeveloper, s.handleDeleteTestAccount))
}

func (s *Server) handleListTestAccounts(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	out, err := s.evidenceStore.ListAccounts(r.Context(), ws)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"accounts": out})
}

func (s *Server) accountEnvsAllowed(w http.ResponseWriter, r *http.Request, ws string, ids ...[]string) bool {
	seen := map[string]bool{}
	for _, list := range ids {
		for _, id := range list {
			if id = strings.TrimSpace(id); id == "" || seen[id] {
				continue
			}
			seen[id] = true
			e, ok := s.evidenceEnv(w, r, ws, id)
			if !ok || !allowedOn(w, r, e, evidence.ActionSecrets) {
				return false
			}
		}
	}
	return true
}

func (s *Server) handleCreateTestAccount(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	author, ok := requireCredentialAuthor(w, r)
	if !ok {
		return
	}
	var in evidence.AccountInput
	if !decodeBody(w, r, &in) {
		return
	}
	if in.EnvironmentIDs != nil && !s.accountEnvsAllowed(w, r, ws, *in.EnvironmentIDs) {
		return
	}
	a, err := s.evidenceStore.CreateAccount(r.Context(), ws, author, in)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	s.auditTestAccount(r, audit.KindTestAccountCreated, a, i18n.Text("api.evidence.audit.account_created", "name", a.Name))
	writeJSON(w, http.StatusCreated, a)
}

func (s *Server) handleUpdateTestAccount(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	var in evidence.AccountInput
	if !decodeBody(w, r, &in) {
		return
	}
	cur, err := s.evidenceStore.GetAccount(r.Context(), ws, r.PathValue("id"))
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	next := cur.EnvironmentIDs
	if in.EnvironmentIDs != nil {
		next = *in.EnvironmentIDs
	}
	renameOnly := len(in.Fields) == 0 && in.EnvironmentIDs == nil
	if !renameOnly && !s.accountEnvsAllowed(w, r, ws, cur.EnvironmentIDs, next) {
		return
	}
	a, err := s.evidenceStore.UpdateAccount(r.Context(), ws, cur.ID, in)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	s.auditTestAccount(r, audit.KindTestAccountUpdated, a, i18n.Text("api.evidence.audit.account_updated", "name", a.Name))
	writeJSON(w, http.StatusOK, a)
}

func (s *Server) handleDeleteTestAccount(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	cur, err := s.evidenceStore.GetAccount(r.Context(), ws, r.PathValue("id"))
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	if !s.accountEnvsAllowed(w, r, ws, cur.EnvironmentIDs) {
		return
	}
	if err := s.evidenceStore.DeleteAccount(r.Context(), ws, cur.ID); err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	s.auditTestAccount(r, audit.KindTestAccountDeleted, cur, i18n.Text("api.evidence.audit.account_deleted", "name", cur.Name))
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) auditTestAccount(r *http.Request, kind audit.EventKind, a *evidence.Account, summary string) {
	if s.auditStore == nil {
		return
	}
	s.auditStore.LogRequest(r, kind, a.ID, "test_account", summary, map[string]string{
		"name":         a.Name,
		"prefix":       a.Prefix,
		"environments": strings.Join(a.EnvironmentIDs, ","),
	})
}
