package api

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/assistant"
	"github.com/MisterDonnuts/thulu/internal/audit"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/chat"
	"github.com/MisterDonnuts/thulu/internal/chatruntime"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/task"
)

const (
	assistantMinWake           = 5 * time.Minute
	assistantMaxWake           = 24 * time.Hour
	assistantMaxRunsPerDay     = 500
	assistantMaxMsgsPerHour    = 60
	assistantMaxAnswersPerTask = 20
	maxAssistantMessage        = 8000
	assistantWakesPage         = 20
)

func (s *Server) SetAssistant(st *assistant.Store) { s.assistantStore = st }

func (s *Server) assistantReady(w http.ResponseWriter, r *http.Request) bool {
	if s.assistantStore == nil || s.chatSvc == nil {
		writeErrKey(w, r, http.StatusServiceUnavailable, "api.assistant.errors.unavailable")
		return false
	}
	return true
}

func assistantRecipient(c *assistant.Config) chat.Creator {
	return chat.Creator{Name: c.RecipientName, Owner: c.RecipientOwner}
}

type assistantView struct {
	Agent      string            `json:"agent"`
	Status     string            `json:"status"`
	Config     *assistant.Config `json:"config,omitempty"`
	Recipient  *recipientView    `json:"recipient,omitempty"`
	LogChatID  string            `json:"log_chat_id,omitempty"`
	Wakes      []assistant.Wake  `json:"wakes"`
	WakesMore  bool              `json:"wakes_more"`
	StartedDay int               `json:"started_last_24h"`
}

type recipientView struct {
	UserID string `json:"user_id,omitempty"`
	Name   string `json:"name"`
	Email  string `json:"email,omitempty"`
	You    bool   `json:"you"`
}

const (
	assistantNoAgent     = "no_agent"
	assistantNoRecipient = "no_recipient"
	assistantReadyStatus = "ready"
)

func (s *Server) handleGetAssistant(w http.ResponseWriter, r *http.Request) {
	if !s.assistantReady(w, r) {
		return
	}
	wid, ok := s.targetWorkspace(w, r)
	if !ok {
		return
	}
	view := assistantView{Status: assistantNoAgent, Wakes: []assistant.Wake{}}
	if at, err := s.chatSvc.Assistant(wid); err == nil {
		view.Agent = at.Name
		view.Status = assistantNoRecipient
	}
	cfg, err := s.assistantStore.Get(r.Context(), wid)
	switch {
	case errors.Is(err, assistant.ErrNotFound):
	case err != nil:
		writeError(w, r, apperr.Status(err), err)
		return
	default:
		view.Config = cfg
		view.Recipient = s.recipientView(r.Context(), cfg)
		if view.Recipient != nil {
			view.Recipient.You = auth.OwnerFromContext(r.Context()) == cfg.RecipientOwner
		}
		if view.Agent != "" && cfg.RecipientOwner != "" {
			view.Status = assistantReadyStatus
			if log, ferr := s.chatSvc.Store().FindLive(r.Context(), &chat.Chat{
				WorkspaceID: wid, AgentType: view.Agent, Topic: chat.TopicLog,
				CreatedBy: cfg.RecipientName, Owner: cfg.RecipientOwner,
			}); ferr == nil {
				view.LogChatID = log.ID
			}
		}
		if view.Wakes, view.WakesMore, err = s.assistantStore.ListWakes(r.Context(), wid, assistantWakesPage, ""); err != nil {
			writeError(w, r, apperr.Status(err), err)
			return
		}
		if view.StartedDay, err = s.assistantStore.StartedSince(r.Context(), wid, time.Now().Add(-24*time.Hour)); err != nil {
			writeError(w, r, apperr.Status(err), err)
			return
		}
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleListWakes(w http.ResponseWriter, r *http.Request) {
	if !s.assistantReady(w, r) {
		return
	}
	wid, ok := s.targetWorkspace(w, r)
	if !ok {
		return
	}
	wakes, more, err := s.assistantStore.ListWakes(r.Context(), wid,
		limitParam(r, assistantWakesPage, 100), r.URL.Query().Get("before"))
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"wakes": wakes, "more": more})
}

func (s *Server) recipientView(ctx context.Context, cfg *assistant.Config) *recipientView {
	if cfg.RecipientOwner == "" {
		return nil
	}
	v := &recipientView{Name: cfg.RecipientName}
	if id, ok := strings.CutPrefix(cfg.RecipientOwner, "user:"); ok {
		v.UserID = id
		if s.authStore != nil {
			if u, err := s.authStore.GetUserByID(ctx, id); err == nil && u != nil {
				v.Email = u.Email
				if u.Name != "" {
					v.Name = u.Name
				}
			}
		}
	}
	return v
}

type assistantSettingsBody struct {
	RecipientUserID string `json:"recipient_user_id"`
	MaxRole         string `json:"max_role"`
	RunsPerDay      int    `json:"runs_per_day"`
	MsgsPerHour     int    `json:"msgs_per_hour"`
	AnswersPerTask  int    `json:"answers_per_task"`
	QuietStart      string `json:"quiet_start"`
	QuietEnd        string `json:"quiet_end"`
	Timezone        string `json:"timezone"`
	AutoConfirm     *bool  `json:"auto_confirm"`
}

func (s *Server) handlePutAssistant(w http.ResponseWriter, r *http.Request) {
	if !s.assistantReady(w, r) {
		return
	}
	wid, ok := s.targetWorkspace(w, r)
	if !ok {
		return
	}
	person, ok := requirePerson(w, r, "api.assistant.labels.person_configuring")
	if !ok {
		return
	}
	var body assistantSettingsBody
	if !decodeBody(w, r, &body) {
		return
	}
	in := assistant.Settings{
		RunsPerDay: body.RunsPerDay, MsgsPerHour: body.MsgsPerHour, AnswersPerTask: body.AnswersPerTask,
		QuietStart: body.QuietStart, QuietEnd: body.QuietEnd, Timezone: body.Timezone,
	}
	if err := assistant.ValidQuiet(in.QuietStart, in.QuietEnd, in.Timezone); err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	switch strings.TrimSpace(body.MaxRole) {
	case "":
	case string(auth.RoleDeveloper):
		in.MaxRole = string(auth.RoleDeveloper)
	default:
		writeErrKey(w, r, http.StatusBadRequest, "api.assistant.errors.bad_max_role", "role", body.MaxRole)
		return
	}
	if !limitInRange(body.RunsPerDay, assistantMaxRunsPerDay) || !limitInRange(body.MsgsPerHour, assistantMaxMsgsPerHour) ||
		!limitInRange(body.AnswersPerTask, assistantMaxAnswersPerTask) {
		writeErrKey(w, r, http.StatusBadRequest, "api.assistant.errors.bad_limits")
		return
	}
	cur, err := s.assistantStore.Get(r.Context(), wid)
	if err != nil && !errors.Is(err, assistant.ErrNotFound) {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	switch {
	case body.RecipientUserID != "":
		owner, name, rerr := s.memberRecipient(r.Context(), wid, body.RecipientUserID)
		if rerr != nil {
			writeError(w, r, apperr.Status(rerr), rerr)
			return
		}
		in.RecipientOwner, in.RecipientName = owner, name
	case cur != nil && cur.RecipientOwner != "":
		in.RecipientOwner, in.RecipientName = cur.RecipientOwner, cur.RecipientName
	default:
		in.RecipientOwner, in.RecipientName = auth.OwnerFromContext(r.Context()), person.Name
	}
	in.AutoConfirm, ok = autoConfirmSetting(r, cur, in.RecipientOwner, body.AutoConfirm)
	if !ok {
		writeErrKey(w, r, http.StatusForbidden, "api.assistant.errors.auto_confirm_recipient")
		return
	}
	cfg, err := s.assistantStore.PutSettings(r.Context(), wid, in)
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	s.endAssistantKeys(r.Context(), wid)
	autoText := i18n.Text("api.assistant.labels.auto_confirm_off")
	if cfg.AutoConfirm {
		autoText = i18n.Text("api.assistant.labels.auto_confirm_on")
	}
	s.emit(r, audit.KindAssistantSettings, "", wid, "assistant",
		i18n.Text("api.assistant.audit.settings", "recipient", cfg.RecipientName, "max_role", orNobody(cfg.MaxRole),
			"auto_confirm", autoText), nil)
	writeJSON(w, http.StatusOK, cfg)
}

func autoConfirmSetting(r *http.Request, cur *assistant.Config, recipient string, want *bool) (on, ok bool) {
	kept := cur != nil && cur.AutoConfirm && cur.RecipientOwner == recipient
	switch {
	case want == nil:
		return kept, true
	case !*want:
		return false, true
	case kept:
		return true, true
	}
	caller := auth.OwnerFromContext(r.Context())
	return true, caller != "" && caller == recipient
}

func (s *Server) memberRecipient(ctx context.Context, workspaceID, userID string) (owner, name string, err error) {
	if s.authStore == nil {
		return "", "", apperr.Unavailable("api.assistant.errors.no_members")
	}
	role, err := s.authStore.GetMemberRole(ctx, workspaceID, userID)
	if err != nil {
		return "", "", err
	}
	if role == "" {
		return "", "", apperr.Invalid("api.assistant.errors.not_a_member")
	}
	if !role.AtLeast(auth.RoleDeveloper) {
		return "", "", apperr.Invalid("api.assistant.errors.recipient_role")
	}
	u, err := s.authStore.GetUserByID(ctx, userID)
	if err != nil || u == nil {
		return "", "", apperr.Invalid("api.assistant.errors.not_a_member")
	}
	name = "user:" + u.ID
	if u.Email != "" {
		name = u.Email
	}
	return "user:" + u.ID, name, nil
}

func (s *Server) endAssistantKeys(ctx context.Context, workspaceID string) {
	if at, err := s.chatSvc.Assistant(workspaceID); err == nil {
		s.endAgentChatKeys(ctx, workspaceID, at.Type)
	}
}

func (s *Server) endAgentChatKeys(ctx context.Context, workspaceID, agentType string) {
	chats, err := s.chatSvc.Store().ListChats(ctx, workspaceID, "", agentType, false)
	if err != nil {
		logx.Warn(err, "api.assistant.log.list_chats", "workspace", workspaceID)
		return
	}
	for i := range chats {
		logx.Warn(s.chatSvc.Runtime().EndDelegation(ctx, chats[i].ID), "api.assistant.log.end_keys", "chat", chats[i].ID)
	}
}

func (s *Server) ensureAssistantConfig(r *http.Request, workspaceID string) {
	if s.assistantStore == nil {
		return
	}
	person, err := auth.AuthorFromRequest(r)
	owner := auth.OwnerFromContext(r.Context())
	if err != nil || person.Agent || owner == "" || strings.HasPrefix(owner, "key:") {
		return
	}
	logx.Warn(s.assistantStore.EnsureRecipient(r.Context(), workspaceID, owner, person.Name),
		"api.assistant.log.ensure_config", "workspace", workspaceID)
}

func (s *Server) assistantRoleCap(ctx context.Context, workspaceID string) auth.Role {
	if s.assistantStore == nil {
		return ""
	}
	cfg, err := s.assistantStore.Get(ctx, workspaceID)
	if err != nil {
		return ""
	}
	return auth.Role(cfg.MaxRole)
}

func (s *Server) assistantCaller(w http.ResponseWriter, r *http.Request) (auth.RunScope, *assistant.Config, bool) {
	if !s.assistantReady(w, r) {
		return auth.RunScope{}, nil, false
	}
	scope := auth.APIKeyRunScope(r.Context())
	if !scope.IsAssistant() {
		writeErrKey(w, r, http.StatusForbidden, "api.assistant.errors.assistant_only")
		return auth.RunScope{}, nil, false
	}
	wid := auth.APIKeyWorkspace(r.Context())
	cfg, err := s.assistantStore.Get(r.Context(), wid)
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return auth.RunScope{}, nil, false
	}
	if scope.DelegatedBy != cfg.RecipientName {
		writeErrKey(w, r, http.StatusForbidden, "api.assistant.errors.recipient_only", "person", cfg.RecipientName)
		return auth.RunScope{}, nil, false
	}
	return scope, cfg, true
}

type assistantMessageBody struct {
	Text string `json:"text"`
}

func (s *Server) handleAssistantMessage(w http.ResponseWriter, r *http.Request) {
	scope, cfg, ok := s.assistantCaller(w, r)
	if !ok {
		return
	}
	var body assistantMessageBody
	if !decodeBody(w, r, &body) {
		return
	}
	body.Text = strings.TrimSpace(body.Text)
	if body.Text == "" || len(body.Text) > maxAssistantMessage {
		writeErrKey(w, r, http.StatusBadRequest, "api.assistant.errors.bad_text", "max", maxAssistantMessage)
		return
	}
	at, err := s.chatSvc.Assistant(cfg.WorkspaceID)
	if err != nil || at.Name != scope.Agent {
		writeErrKey(w, r, http.StatusForbidden, "api.assistant.errors.assistant_only")
		return
	}
	if until, quiet := cfg.QuietUntil(time.Now()); quiet {
		s.holdForQuietHours(w, r, cfg, until)
		return
	}
	sent, err := s.chatSvc.Store().CountAgentMessagesSince(r.Context(), cfg.WorkspaceID, at.Type, time.Now().Add(-time.Hour))
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, err)
		return
	}
	if sent >= cfg.MsgsPerHour {
		writeErrKey(w, r, http.StatusTooManyRequests, "api.assistant.errors.message_cap", "max", cfg.MsgsPerHour)
		return
	}
	c, created, err := s.chatSvc.TopicChat(r.Context(), cfg.WorkspaceID, at, assistantRecipient(cfg), chat.TopicInbox,
		i18n.Text("api.assistant.labels.inbox_title"))
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	msg, err := s.chatSvc.AgentSays(r.Context(), c, body.Text, map[string]string{"source": "assistant_send"})
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"chat_id": c.ID, "created": created, "message_id": msg.ID})
}

func (s *Server) holdForQuietHours(w http.ResponseWriter, r *http.Request, cfg *assistant.Config, until time.Time) {
	at, reason := until, i18n.Text("api.assistant.wakes.quiet_over")
	if cfg.WakeFirm && cfg.WakeAt != nil {
		if cfg.WakeAt.Before(at) {
			at = *cfg.WakeAt
		}
		if !strings.Contains(cfg.WakeReason, reason) {
			reason = cfg.WakeReason + "\n" + reason
		}
	}
	if _, err := s.assistantStore.SetWake(r.Context(), cfg.WorkspaceID, at, reason, true); err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	writeErrKey(w, r, http.StatusConflict, "api.assistant.errors.quiet_hours", "until", until.Format("15:04 MST"))
}

type assistantChatView struct {
	ID             string     `json:"id"`
	Topic          string     `json:"topic"`
	Title          string     `json:"title"`
	LastAgentAt    *time.Time `json:"last_agent_message_at,omitempty"`
	LastPersonAt   *time.Time `json:"last_person_message_at,omitempty"`
	AwaitingPerson bool       `json:"awaiting_person"`
}

func (s *Server) handleAssistantChats(w http.ResponseWriter, r *http.Request) {
	_, cfg, ok := s.assistantCaller(w, r)
	if !ok {
		return
	}
	out, err := s.assistantChats(r.Context(), cfg)
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) assistantChats(ctx context.Context, cfg *assistant.Config) ([]assistantChatView, error) {
	out := []assistantChatView{}
	at, err := s.chatSvc.Assistant(cfg.WorkspaceID)
	if errors.Is(err, chatruntime.ErrAssistantNotFound) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	chats, err := s.chatSvc.Store().ListTopicChats(ctx, cfg.WorkspaceID, at.Type, cfg.RecipientOwner)
	if err != nil {
		return nil, err
	}
	for i := range chats {
		c := &chats[i]
		if c.Topic != chat.TopicInbox {
			continue
		}
		v := assistantChatView{ID: c.ID, Topic: c.Topic, Title: c.Title}
		agentAt, personAt, err := s.chatSvc.Store().LastMessageTimes(ctx, c.ID)
		if err != nil {
			return nil, err
		}
		if !agentAt.IsZero() {
			v.LastAgentAt = &agentAt
		}
		if !personAt.IsZero() {
			v.LastPersonAt = &personAt
		}
		decidedAt, err := s.chatSvc.Store().LastDecision(ctx, c.ID)
		if err != nil {
			return nil, err
		}
		v.AwaitingPerson = !agentAt.IsZero() && agentAt.After(personAt) && agentAt.After(decidedAt)
		out = append(out, v)
	}
	return out, nil
}

type assistantNotesBody struct {
	Notes string `json:"notes"`
}

func (s *Server) handleGetAssistantNotes(w http.ResponseWriter, r *http.Request) {
	_, cfg, ok := s.assistantCaller(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"notes": cfg.Notes, "updated_at": cfg.NotesUpdatedAt})
}

func (s *Server) assistantOrAdmin(w http.ResponseWriter, r *http.Request) (string, bool) {
	if !s.assistantReady(w, r) {
		return "", false
	}
	if scope := auth.APIKeyRunScope(r.Context()); scope.IsRun() {
		_, cfg, ok := s.assistantCaller(w, r)
		if !ok {
			return "", false
		}
		return cfg.WorkspaceID, true
	}
	if !auth.CallerRole(r.Context()).AtLeast(auth.RoleAdmin) {
		writeErrKey(w, r, http.StatusForbidden, "api.assistant.errors.admin_only")
		return "", false
	}
	return s.targetWorkspace(w, r)
}

func (s *Server) handlePutAssistantNotes(w http.ResponseWriter, r *http.Request) {
	wid, ok := s.assistantOrAdmin(w, r)
	if !ok {
		return
	}
	var body assistantNotesBody
	if !decodeBody(w, r, &body) {
		return
	}
	if err := s.assistantStore.SetNotes(r.Context(), wid, body.Notes); err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type assistantWakeBody struct {
	InMinutes int    `json:"in_minutes"`
	Reason    string `json:"reason"`
}

func (s *Server) handleAssistantWakeAt(w http.ResponseWriter, r *http.Request) {
	scope, cfg, ok := s.assistantCaller(w, r)
	if !ok {
		return
	}
	var body assistantWakeBody
	if !decodeBody(w, r, &body) {
		return
	}
	in := time.Duration(body.InMinutes) * time.Minute
	in = max(assistantMinWake, min(assistantMaxWake, in))
	reason := strings.TrimSpace(body.Reason)
	if len(reason) > 500 {
		reason = reason[:500]
	}
	at := time.Now().Add(in)
	c, err := s.chatSvc.Store().GetChat(r.Context(), scope.ChatID)
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	firm := c.Topic != chat.TopicLog
	kept, err := s.assistantStore.SetWake(r.Context(), cfg.WorkspaceID, at, reason, firm)
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	if kept {
		writeErrKey(w, r, http.StatusConflict, "api.assistant.errors.wake_promised")
		return
	}
	out := map[string]any{"wake_at": at.UTC(), "in_minutes": int(in / time.Minute), "even_if_unchanged": firm}
	if until, quiet := cfg.QuietUntil(at); quiet {
		out["quiet_until"] = until.UTC()
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleAssistantWakeNow(w http.ResponseWriter, r *http.Request) {
	if !s.assistantReady(w, r) {
		return
	}
	wid, ok := s.targetWorkspace(w, r)
	if !ok {
		return
	}
	if _, ok := requirePerson(w, r, "api.assistant.labels.person_waking"); !ok {
		return
	}
	wake, err := s.wakeAssistant(r.Context(), wid, assistant.CauseManual)
	switch {
	case err != nil:
		writeError(w, r, apperr.Status(err), err)
	case wake == nil:
		writeErrKey(w, r, http.StatusConflict, "api.assistant.errors.busy")
	default:
		writeJSON(w, http.StatusOK, wake)
	}
}

func limitInRange(v, upTo int) bool { return v >= 0 && v <= upTo }

func (s *Server) assistantAnswerAllowed(ctx context.Context, t *task.Task) error {
	limit := assistant.DefaultAnswersPerTask
	if s.assistantStore != nil {
		switch cfg, err := s.assistantStore.Get(ctx, t.WorkspaceID); {
		case err == nil:
			limit = cfg.AnswersPerTask
		case !errors.Is(err, assistant.ErrNotFound):
			return err
		}
	}
	n, err := s.taskStore.CountAnsweredInStage(ctx, t.ID, auth.APIKeyRunScope(ctx).Agent)
	if err != nil {
		return err
	}
	if n >= limit {
		return apperr.Conflict("api.assistant.errors.answer_cap", "max", limit)
	}
	return nil
}
