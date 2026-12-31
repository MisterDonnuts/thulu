package api

import (
	"context"
	"net/http"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/audit"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/chat"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
)

func (s *Server) autoConfirmContext(ctx context.Context, c *chat.Chat) context.Context {
	if s.assistantStore == nil || !s.chatSvc.IsAssistantChat(c) {
		return nil
	}
	cfg, err := s.assistantStore.Get(ctx, c.WorkspaceID)
	if err != nil || !cfg.AutoConfirm || cfg.RecipientName != c.DelegatedBy {
		return nil
	}
	role := auth.RoleAdmin
	if id, ok := strings.CutPrefix(cfg.RecipientOwner, "user:"); ok {
		if s.authStore == nil {
			return nil
		}
		member, err := s.authStore.GetMemberRole(ctx, c.WorkspaceID, id)
		if err != nil || !member.AtLeast(auth.RoleDeveloper) {
			return nil
		}
		if !member.AtLeast(auth.RoleAdmin) {
			role = member
		}
	}
	if cfg.MaxRole == string(auth.RoleDeveloper) {
		role = auth.RoleDeveloper
	}
	email := cfg.RecipientName
	if strings.HasPrefix(email, "user:") {
		email = ""
	}
	as, ok := auth.AsPerson(ctx, cfg.RecipientOwner, email, c.WorkspaceID, role)
	if !ok {
		return nil
	}
	return as
}

func (s *Server) autoConfirm(as context.Context, w http.ResponseWriter, r *http.Request, c *chat.Chat, a *chat.Action) {
	a, err := s.chatSvc.Store().DecideAction(as, c.ID, a.ID, chat.ActionConfirmed, chat.DecidedAuto)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, err)
		return
	}
	rec := s.replayIn(as, r, a)
	code, errText := replayOutcome(rec)
	logx.Warn(s.chatSvc.Store().RecordActionResult(as, a, code, errText), "api.chats.log.record_action_result_failed", "action", a.ID)
	s.publishAction(chat.EventActionDecided, c, a)
	s.emit(r, audit.KindChatActionConfirmed, "", a.ID, "chat_action",
		i18n.Text("api.chats.audit.action_auto_confirmed", "person", c.DelegatedBy, "agent", a.Agent, "summary", a.Summary, "code", code), nil)
	for k, vs := range rec.Header() {
		for _, v := range vs {
			w.Header().Add(k, v)
		}
	}
	w.WriteHeader(rec.Code)
	_, _ = w.Write(rec.Body.Bytes())
}
