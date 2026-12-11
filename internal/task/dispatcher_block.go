package task

import (
	"context"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/logx"
)

type BlockInfo struct {
	Stage  string `json:"stage,omitempty"`
	Agent  string `json:"agent,omitempty"`
	Cause  string `json:"cause"`
	Reason string `json:"reason,omitempty"`
}

const (
	BlockVerdict            = "verdict"
	BlockAuditor            = "auditor"
	BlockKickBackLimit      = "kick_back_limit"
	BlockKickBackRepeated   = "kick_back_repeated"
	BlockReleased           = "released"
	BlockNoTarget           = "no_target"
	BlockAuditorFailed      = "auditor_failed"
	BlockAuditorNoVerdict   = "auditor_no_verdict"
	BlockVerdictMissing     = "verdict_missing"
	BlockVerdictUndelivered = "verdict_undelivered"
)

func (d *Dispatcher) block(ctx context.Context, taskID string, stage Stage, b BlockInfo) {
	b.Stage = string(stage)
	b.Agent = strings.TrimPrefix(b.Agent, "agent:")
	logx.Warn(d.store.RecordEvent(ctx, taskID, EventTaskBlocked, "", "octopus", b.Cause, b),
		"task.log.record_task_blocked", "task", taskID)
	d.setStatus(ctx, taskID, StatusBlocked)
}

func kickBackAgent(req kickBackReq) string {
	if name, ok := strings.CutPrefix(req.Actor, "agent:"); ok {
		return name
	}
	return req.Agent
}
