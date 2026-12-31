package api

import (
	"net/http"
	"strconv"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/audit"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/jev"
)

func (s *Server) registerJevRoutes(mux *http.ServeMux, rr roleGate) {
	mux.HandleFunc("GET /settings/jev", rr(auth.RoleDeveloper, s.handleGetJev))
	mux.HandleFunc("PUT /settings/jev", rr(auth.RoleAdmin, s.handlePutJev))
	mux.HandleFunc("DELETE /settings/jev", rr(auth.RoleAdmin, s.handleDeleteJev))
	mux.HandleFunc("POST /settings/jev/check", rr(auth.RoleAdmin, s.handleCheckJev))
}

func (s *Server) jev() *jev.Client {
	s.jevOnce.Do(func() {
		if s.jevClient == nil {
			s.jevClient = jev.New()
		}
	})
	return s.jevClient
}

func (s *Server) handleGetJev(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	set, err := s.evidenceStore.GetJevSettings(r.Context(), ws)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, set)
}

func (s *Server) handlePutJev(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	author, ok := requireAuthor(w, r)
	if !ok {
		return
	}
	var in evidence.JevInput
	if !decodeBody(w, r, &in) {
		return
	}
	set, err := s.evidenceStore.SetJevSettings(r.Context(), ws, author.Name, in)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	if s.auditStore != nil {
		s.auditStore.LogRequest(r, audit.KindJevSettingsUpdated, ws, "jev",
			i18n.Text("api.jev.audit.updated"), map[string]string{
				"key_changed": strconv.FormatBool(in.Key != nil),
				"base_url":    set.BaseURL,
				"daily_limit": strconv.Itoa(set.DailyLimit),
				"images":      set.Images,
			})
	}
	writeJSON(w, http.StatusOK, set)
}

func (s *Server) handleDeleteJev(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	if err := s.evidenceStore.DeleteJevSettings(r.Context(), ws); err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	if s.auditStore != nil {
		s.auditStore.LogRequest(r, audit.KindJevSettingsDeleted, ws, "jev", i18n.Text("api.jev.audit.deleted"), nil)
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleCheckJev(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	key, base, err := s.evidenceStore.JevKey(r.Context(), ws)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	ans, err := s.jev().Ask(r.Context(), base, key, jev.Probe())
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "status": 0,
			"message": apperr.LocalizeCtx(r.Context(), err)})
		return
	}
	out := map[string]any{"ok": ans.Status >= 200 && ans.Status < 300, "status": ans.Status,
		"ms": ans.Took.Milliseconds()}
	if ans.Status == http.StatusUnauthorized || ans.Status == http.StatusForbidden {
		out["message"] = i18n.TCtx(r.Context(), "api.jev.check.refused")
	} else if ans.Status >= 300 {
		out["message"] = i18n.TCtx(r.Context(), "api.jev.check.failed", "status", ans.Status)
	}
	writeJSON(w, http.StatusOK, out)
}
