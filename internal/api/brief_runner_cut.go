package api

import (
	"context"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/task"
)

func (s *Server) writeBriefRunnerCut(ctx context.Context, b *strings.Builder, t *task.Task, audit bool) {
	scope := auth.APIKeyRunScope(ctx)
	if audit || scope.Agent == "" || scope.TaskID != t.ID {
		return
	}
	stage := task.Stage(scope.Stage)
	if stage == "" {
		stage = t.Stage
	}
	if c, ok := s.taskStore.LastRunnerCut(ctx, t.ID, scope.Agent, stage); ok {
		b.WriteString(c.Notice())
	}
}
