package api

import (
	"context"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/settings"
	"github.com/MisterDonnuts/thulu/internal/task"
)

const maxDecisionReasonRunes = 4000

func personCredential(r *http.Request, a auth.Author) bool {
	return !a.Agent && !auth.IsAPIKeyAuthed(r.Context())
}

func decisionReason(w http.ResponseWriter, r *http.Request, author auth.Author, raw *string, required bool,
	requiredKey string,
) (string, bool) {
	reason := ""
	if raw != nil {
		reason = strings.TrimSpace(*raw)
	}
	if utf8.RuneCountInString(reason) > maxDecisionReasonRunes {
		writeErrKey(w, r, http.StatusBadRequest, "api.tasks.errors.reason_too_long", "max", maxDecisionReasonRunes)
		return "", false
	}
	if reason == "" && required && personCredential(r, author) {
		writeErrKey(w, r, http.StatusBadRequest, requiredKey)
		return "", false
	}
	return reason, true
}

func (s *Server) postDecision(ctx context.Context, taskID, stopID string, author auth.Author, reason string,
	meta task.CommentMeta,
) string {
	if reason == "" {
		return ""
	}
	c, err := s.taskStore.PostComment(ctx, task.NewComment{
		TaskID: taskID, ThreadID: stopID, Source: commentSource(author), Author: author.Name, Body: reason,
		Kind: task.CommentDecision, Meta: &meta,
	})
	if err != nil {
		logx.Warn(err, "api.tasks.log.post_decision", "task", taskID)
		return ""
	}
	return c.ID
}

func (s *Server) openStop(ctx context.Context, taskID string) string {
	id, err := s.taskStore.OpenStopThread(ctx, taskID)
	logx.Warn(err, "api.tasks.log.open_stop", "task", taskID)
	return id
}

func (s *Server) movesBackOn(t *task.Task, from, to task.Stage) bool {
	stages := s.stagesFor(t)
	f, okFrom := stages.Get(from)
	tt, okTo := stages.Get(to)
	return okFrom && okTo && !f.Virtual && !tt.Virtual && tt.Position < f.Position
}

func (s *Server) agentTurnsPerThread(ctx context.Context, workspaceID string) int {
	if s.settingsStore == nil {
		return settings.DefaultAgentTurnsPerThread
	}
	return s.settingsStore.AgentTurnsPerThread(ctx, workspaceID)
}
