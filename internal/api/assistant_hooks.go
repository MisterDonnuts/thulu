package api

import (
	"context"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/automation"
	"github.com/MisterDonnuts/thulu/internal/task"
)

func (s *Server) questionAskedHooks(ctx context.Context, t *task.Task, q *task.Question) {
	detail := q.Agent
	if len(q.Payload.Questions) > 0 {
		detail += ": " + briefLine(q.Payload.Questions[0].Question)
	}
	s.noteAssistantEvent(ctx, t, assistantEventQuestion, detail)
	s.publishTaskAutomationEvent(context.WithoutCancel(ctx), automation.EventQuestionAsked, t, map[string]any{
		"question_id": q.ID, "agent": q.Agent, "question_kind": q.Kind, "blocking": q.Blocking,
	})
}

func (s *Server) approvalRequestedHooks(ctx context.Context, t *task.Task, a *task.Approval) {
	s.noteAssistantEvent(ctx, t, assistantEventApproval, a.Label)
	s.publishTaskAutomationEvent(context.WithoutCancel(ctx), automation.EventApprovalRequested, t, map[string]any{
		"approval_id": a.ID, "label": a.Label, "approval_key": a.Key,
	})
}

func (s *Server) taskStalledHooks(ctx context.Context, t *task.Task, status task.RunStatus) {
	s.noteAssistantEvent(ctx, t, assistantEventStalled, strings.TrimSpace(string(status)))
	s.publishTaskAutomationEvent(ctx, automation.EventTaskStalled, t, nil)
}
