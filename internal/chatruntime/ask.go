package chatruntime

import (
	"context"
	"errors"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/chat"
	"github.com/MisterDonnuts/thulu/internal/types"
)

var ErrNoReply error = apperr.Precondition("chatruntime.errors.no_reply")

func (s *Service) Ask(ctx context.Context, workspaceID string, at *types.AgentType, topic, text string,
	meta map[string]string,
) (*chat.Message, error) {
	c, err := s.daemonChat(ctx, workspaceID, at, topic)
	if err != nil {
		return nil, err
	}
	done := make(chan error, 1)
	asked, err := s.WakeTurn(ctx, c, text, meta, func(turnErr error) { done <- turnErr })
	if err != nil {
		return nil, err
	}
	select {
	case <-ctx.Done():
		s.CancelTurn(c.ID)
		return nil, ctx.Err()
	case err = <-done:
	}
	if err != nil {
		return nil, err
	}
	reply, err := s.store.LastMessage(ctx, c.ID)
	if err != nil {
		return nil, err
	}
	if reply == nil || reply.ID == asked.ID || reply.Role != chat.RoleAssistant || reply.Metadata[chat.MetaError] != "" {
		return nil, ErrNoReply
	}
	return reply, nil
}

func (s *Service) daemonChat(ctx context.Context, workspaceID string, at *types.AgentType, topic string) (*chat.Chat, error) {
	want := &chat.Chat{
		WorkspaceID: workspaceID, AgentType: at.Type, Topic: topic, CreatedBy: chat.SystemCreator,
	}
	c, err := s.store.FindLive(ctx, want)
	if err == nil {
		return c, nil
	}
	if !errors.Is(err, chat.ErrNotFound) {
		return nil, err
	}
	want.Title = truncateTitle(capitalize(at.Name))
	if err := s.store.CreateChat(ctx, want); err != nil {
		return nil, err
	}
	return want, nil
}
