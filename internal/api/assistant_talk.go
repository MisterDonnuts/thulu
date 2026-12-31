package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/assistant"
	"github.com/MisterDonnuts/thulu/internal/chat"
	"github.com/MisterDonnuts/thulu/internal/chatruntime"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/strx"
)

const (
	talkFromPerson    = "person"
	talkFromAssistant = "assistant"
	talkFromThulu     = "thulu"

	assistantHistoryDefault = 20
	assistantHistoryMax     = 50
	assistantHistoryText    = 4000
	assistantHistoryActions = 20
)

type talkMessage struct {
	From   string    `json:"from"`
	Author string    `json:"author"`
	Text   string    `json:"text"`
	At     time.Time `json:"at"`
}

type talkAction struct {
	ID        string            `json:"id"`
	Summary   string            `json:"summary"`
	Status    chat.ActionStatus `json:"status"`
	Error     string            `json:"error,omitempty"`
	At        time.Time         `json:"asked_at"`
	DecidedAt *time.Time        `json:"decided_at,omitempty"`
}

type assistantTalk struct {
	Messages       []talkMessage `json:"messages"`
	Actions        []talkAction  `json:"actions"`
	LastAgentAt    *time.Time    `json:"last_agent_message_at,omitempty"`
	LastPersonAt   *time.Time    `json:"last_person_message_at,omitempty"`
	AwaitingPerson bool          `json:"awaiting_person"`
}

func (s *Server) assistantTalk(ctx context.Context, cfg *assistant.Config, limit int) (assistantTalk, error) {
	out := assistantTalk{Messages: []talkMessage{}, Actions: []talkAction{}}
	chats, err := s.assistantChats(ctx, cfg)
	if err != nil || len(chats) == 0 {
		return out, err
	}
	c := chats[0]
	out.LastAgentAt, out.LastPersonAt, out.AwaitingPerson = c.LastAgentAt, c.LastPersonAt, c.AwaitingPerson
	msgs, err := s.chatSvc.Store().ListMessages(ctx, c.ID, limit, "")
	if err != nil {
		return out, err
	}
	for i := range msgs {
		m := &msgs[i]
		from := talkFromAssistant
		switch {
		case m.Author == chat.SystemCreator:
			from = talkFromThulu
		case m.Role == chat.RoleUser:
			from = talkFromPerson
		}
		out.Messages = append(out.Messages, talkMessage{
			From: from, Author: m.Author, Text: strx.Ellipsis(m.Text, assistantHistoryText), At: m.CreatedAt,
		})
	}
	acts, err := s.chatSvc.Store().ListActions(ctx, c.ID, "")
	if err != nil {
		return out, err
	}
	if len(acts) > assistantHistoryActions {
		acts = acts[len(acts)-assistantHistoryActions:]
	}
	for i := range acts {
		a := &acts[i]
		out.Actions = append(out.Actions, talkAction{
			ID: a.ID, Summary: a.Summary, Status: a.Status, Error: a.ResultError, At: a.CreatedAt, DecidedAt: a.DecidedAt,
		})
	}
	return out, nil
}

func (s *Server) handleAssistantHistory(w http.ResponseWriter, r *http.Request) {
	_, cfg, ok := s.assistantCaller(w, r)
	if !ok {
		return
	}
	limit, err := strconv.Atoi(r.URL.Query().Get("limit"))
	if err != nil || limit <= 0 {
		limit = assistantHistoryDefault
	}
	talk, err := s.assistantTalk(r.Context(), cfg, min(limit, assistantHistoryMax))
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	writeJSON(w, http.StatusOK, talk)
}

func (s *Server) chatForHeldAction(ctx context.Context, c *chat.Chat) (*chat.Chat, error) {
	if c.Topic != chat.TopicLog {
		return c, nil
	}
	at, err := s.chatSvc.Assistant(c.WorkspaceID)
	if errors.Is(err, chatruntime.ErrAssistantNotFound) {
		return c, nil
	}
	if err != nil {
		return nil, err
	}
	inbox, _, err := s.chatSvc.TopicChat(ctx, c.WorkspaceID, at, chat.Creator{Name: c.CreatedBy, Owner: c.Owner},
		chat.TopicInbox, i18n.Text("api.assistant.labels.inbox_title"))
	return inbox, err
}

func (s *Server) noteActionDecided(ctx context.Context, c *chat.Chat, a *chat.Action) {
	if s.assistantStore == nil || !s.chatSvc.IsAssistantChat(c) {
		return
	}
	detail := string(a.Status) + ": " + a.Summary
	if a.ResultError != "" {
		detail += " (" + a.ResultError + ")"
	}
	logx.Warn(s.assistantStore.AddEvent(context.WithoutCancel(ctx), c.WorkspaceID, assistant.Event{
		Kind: assistantEventDecision, Detail: detail,
	}), "api.assistant.log.add_event", "task", a.ID)
}
