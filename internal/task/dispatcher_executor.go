package task

import (
	"context"

	"github.com/MisterDonnuts/thulu/internal/types"
)

type ExecutorEnv func(ctx context.Context, env map[string]string, workspaceID string, agentType *types.AgentType)

func (d *Dispatcher) WithExecutorEnv(fn ExecutorEnv) *Dispatcher {
	d.executorEnv = fn
	return d
}

func (d *Dispatcher) applyExecutor(ctx context.Context, env map[string]string, workspaceID string, agentType *types.AgentType) {
	if d.executorEnv != nil && agentType.IsTester() {
		d.executorEnv(ctx, env, workspaceID, agentType)
	}
}
