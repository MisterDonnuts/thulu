package task

import (
	"context"

	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/types"
)

type LaunchGate func(ctx context.Context, t *Task, agentType *types.AgentType) bool

func (d *Dispatcher) WithLaunchGate(g LaunchGate) *Dispatcher {
	d.launchGate = g
	return d
}

func (d *Dispatcher) ReleaseHeld(ctx context.Context, taskID string, stage Stage, why Note) {
	t, ok := d.stillHeld(ctx, taskID, stage)
	if !ok {
		return
	}
	d.systemComment(ctx, taskID, why)
	agentName := t.AssignedAgent(stage)
	if agentType := d.launcher.FindAgentType(t.WorkspaceID, agentName); agentType != nil {
		go d.launchStage(ctx, t, stage, agentName, agentType, launchOpts{})
	}
}

func (d *Dispatcher) AdvanceHeld(ctx context.Context, taskID string, stage Stage, why Note) {
	t, ok := d.stillHeld(ctx, taskID, stage)
	if !ok {
		return
	}
	d.systemComment(ctx, taskID, why)
	d.autoAdvanceStage(ctx, t, taskID, stage, auditedRun{Agent: t.AssignedAgent(stage)})
}

func (d *Dispatcher) stillHeld(ctx context.Context, taskID string, stage Stage) (*Task, bool) {
	t, err := d.store.GetRow(ctx, taskID)
	logx.Warn(err, "task.log.held_launch_lookup", "task", taskID)
	if t == nil || t.Stage != stage || t.Status == StatusRunning || d.RunInFlight(taskID) {
		return nil, false
	}
	return t, true
}
