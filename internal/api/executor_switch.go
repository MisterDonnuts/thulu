package api

import (
	"context"
	"net/http"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/chatruntime"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/types"
)

func (s *Server) handleSwitchExecutor(w http.ResponseWriter, r *http.Request) {
	ws, rec, meta, ok := s.newCaseRecording(w, r)
	if !ok {
		return
	}
	var body types.Executor
	if !decodeBody(w, r, &body) {
		return
	}
	author, ok := requireAuthor(w, r)
	if !ok {
		return
	}
	ctx, e := r.Context(), body.Normalize()
	if err := s.switchExecutor(ctx, ws, rec, meta, e); err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	label := executorLabel(ctx, e)
	if meta.Executor.Same() && !e.Same() {
		if _, _, err := s.chatSvc.Post(ctx, rec.ChatID, chatruntime.Post{Author: author.Name, Mode: chatruntime.PostSteer,
			Text:     i18n.TCtx(ctx, "api.evidence_new_case.switch.text", "executor", label),
			TurnText: i18n.TCtx(ctx, "api.evidence_new_case.switch.brief", "executor", label)}); err != nil {
			writeEvidenceErr(w, r, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"executor": e, "clicks": label})
}

func (s *Server) switchExecutor(ctx context.Context, ws string, rec *evidence.Recording, meta *evidence.RecordingMeta, e types.Executor) error {
	if rec.Status != evidence.RecordingOpen {
		return apperr.Conflict("executor.errors.recording_closed")
	}
	if e == meta.Executor {
		return nil
	}
	c, err := s.chatSvc.Store().GetChat(ctx, rec.ChatID)
	if err != nil {
		return err
	}
	tester, err := s.chatSvc.AgentType(ws, c.AgentType)
	if err != nil {
		return err
	}
	if err := s.executorReady(ctx, ws, tester, e); err != nil {
		return err
	}
	if e.Kind == types.ExecutorModel {
		route, rerr := s.resolveExecutor(ctx, ws, tester, e)
		if rerr != nil {
			return rerr
		}
		if route.oauth != "" {
			return apperr.Precondition("executor.errors.only_from_start")
		}
	}
	return s.evidenceStore.SetRecordingExecutor(ctx, rec.ID, e)
}
