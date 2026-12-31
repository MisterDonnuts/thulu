package chatruntime

import (
	"context"
	"errors"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/chat"
	"github.com/MisterDonnuts/thulu/internal/types"
)

const assistantDelegation = 100 * 365 * 24 * time.Hour

var ErrAssistantNotFound error = apperr.Precondition("chatruntime.errors.no_assistant")

func (s *Service) Assistant(workspaceID string) (*types.AgentType, error) {
	return s.AgentOfKind(workspaceID, types.AgentKindAssistant, ErrAssistantNotFound)
}

func (s *Service) AgentOfKind(workspaceID, kind string, notFound error) (*types.AgentType, error) {
	all, err := s.allAgentTypes(workspaceID)
	if err != nil {
		return nil, apperr.Wrap(err, "chatruntime.errors.discover_agents")
	}
	for i := range all {
		if all[i].Kind == kind {
			at := all[i]
			return &at, nil
		}
	}
	return nil, notFound
}

func (s *Service) ensureAssistantDelegation(ctx context.Context, c *chat.Chat) error {
	if !c.Personal() || c.CreatedBy == "" || c.Archived() {
		return nil
	}
	now := time.Now()
	if c.Delegated(now) && c.DelegatedBy == c.CreatedBy {
		return nil
	}
	if !s.isAssistantChat(c) {
		return nil
	}
	until := now.Add(assistantDelegation)
	if err := s.store.SetDelegation(ctx, c.ID, c.CreatedBy, until); err != nil {
		return err
	}
	c.DelegatedBy, c.DelegatedUntil = c.CreatedBy, &until
	return nil
}

func (s *Service) IsAssistantChat(c *chat.Chat) bool {
	if c == nil {
		return false
	}
	at, err := s.AgentType(c.WorkspaceID, c.AgentType)
	return err == nil && at.IsAssistant()
}

func (s *Service) TopicChat(ctx context.Context, workspaceID string, at *types.AgentType, recipient chat.Creator,
	topic, title string,
) (c *chat.Chat, created bool, err error) {
	if recipient.Owner == "" || recipient.Name == "" {
		return nil, false, apperr.Precondition("chatruntime.errors.no_recipient")
	}
	want := &chat.Chat{
		WorkspaceID: workspaceID, AgentType: at.Type, Topic: topic,
		CreatedBy: recipient.Name, Owner: recipient.Owner,
	}
	c, err = s.store.FindLive(ctx, want)
	if err == nil {
		return c, false, s.ensureAssistantDelegation(ctx, c)
	}
	if !errors.Is(err, chat.ErrNotFound) {
		return nil, false, err
	}
	if title == "" {
		title = capitalize(at.Name)
	}
	want.Title = truncateTitle(title)
	if err := s.store.CreateChat(ctx, want); err != nil {
		return nil, false, err
	}
	if err := s.ensureAssistantDelegation(ctx, want); err != nil {
		return nil, false, err
	}
	s.bus.Publish(chat.Event{Type: chat.EventChatCreated, Chat: want}.For(want))
	return want, true, nil
}

func (s *Service) AgentSays(ctx context.Context, c *chat.Chat, text string, meta map[string]string) (*chat.Message, error) {
	msg, err := s.store.AddMessage(ctx, &chat.Message{
		ChatID: c.ID, Role: chat.RoleAssistant, Author: c.AgentType, Text: text, Metadata: meta,
	})
	if err != nil {
		return nil, err
	}
	s.publishMessage(c, msg)
	return msg, nil
}

type freshTurnKey struct{}

func (s *Service) WakeTurn(ctx context.Context, c *chat.Chat, text string, meta map[string]string,
	done func(error),
) (*chat.Message, error) {
	if s.rt.TurnInFlight(c.ID) {
		return nil, ErrTurnInFlight
	}
	if err := s.store.UpdateSessionID(ctx, c.ID, ""); err != nil {
		return nil, err
	}
	msg, _, err := s.Post(context.WithValue(ctx, freshTurnKey{}, true), c.ID, Post{
		Author: chat.SystemCreator, Text: text, Meta: meta, Mode: PostRefuse, Done: done,
	})
	return msg, err
}

func (s *Service) isAssistantChat(c *chat.Chat) bool {
	at, err := s.AgentType(c.WorkspaceID, c.AgentType)
	return err == nil && at.IsAssistant()
}

func freshTurn(ctx context.Context) bool {
	v, ok := ctx.Value(freshTurnKey{}).(bool)
	return ok && v
}

func (s *Service) Notice(ctx context.Context, c *chat.Chat, text string) (*chat.Message, error) {
	msg, err := s.store.AddMessage(ctx, &chat.Message{
		ChatID: c.ID, Role: chat.RoleAssistant, Author: chat.SystemCreator, Text: text,
		Metadata: map[string]string{"source": "assistant_notice"},
	})
	if err != nil {
		return nil, err
	}
	s.publishMessage(c, msg)
	return msg, nil
}
