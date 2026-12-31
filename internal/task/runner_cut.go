package task

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/runner"
)

type RunnerCut struct {
	Reason string    `json:"reason"`
	Detail string    `json:"detail,omitempty"`
	Runner string    `json:"runner,omitempty"`
	RunID  string    `json:"run_id,omitempty"`
	At     time.Time `json:"-"`
}

func IsRunnerCut(reason string) bool {
	switch reason {
	case runner.StopMemoryLimit, runner.StopMachineLowMemory, runner.StopMachineLowDisk, runner.StopDeadline:
		return true
	}
	return false
}

func (c RunnerCut) AgentCaused() bool {
	return c.Reason == runner.StopMemoryLimit || c.Reason == runner.StopDeadline
}

func (d *Dispatcher) recordRunnerCut(ctx context.Context, taskID string, rep RunnerReport) {
	if !IsRunnerCut(rep.StopReason) || rep.Instance == "" {
		return
	}
	c := RunnerCut{Reason: rep.StopReason, Detail: rep.Error, Runner: rep.Runner, RunID: rep.RunID}
	logx.Warn(d.store.RecordEvent(ctx, taskID, EventRunnerStopped, rep.Instance, "runner:"+rep.Runner,
		NoteOf("task.comments.runner_cut", "runner", c.Runner, "why", c.Why()).Text(), c),
		"task.log.record_runner_cut", "task", taskID)
}

func (c RunnerCut) Why() string {
	if c.Detail != "" {
		return c.Detail
	}
	switch c.Reason {
	case runner.StopMemoryLimit:
		return i18n.Text("task.prompts.runner_cut_memory")
	case runner.StopMachineLowMemory:
		return i18n.Text("task.prompts.runner_cut_machine_memory")
	case runner.StopMachineLowDisk:
		return i18n.Text("task.prompts.runner_cut_machine_disk")
	default:
		return i18n.Text("task.prompts.runner_cut_deadline")
	}
}

func (c RunnerCut) Notice() string {
	var advice string
	switch c.Reason {
	case runner.StopMemoryLimit, runner.StopMachineLowMemory:
		advice = i18n.Text("task.prompts.runner_cut_advice_memory")
	case runner.StopMachineLowDisk:
		advice = i18n.Text("task.prompts.runner_cut_advice_disk")
	default:
		advice = i18n.Text("task.prompts.runner_cut_advice_deadline")
	}
	return i18n.Text("task.prompts.runner_cut_notice", "why", c.Why(), "advice", advice)
}

func (s *Store) LastRunnerCut(ctx context.Context, taskID, agent string, stage Stage) (RunnerCut, bool) {
	var raw string
	var at time.Time
	err := s.db.QueryRowContext(ctx, s.rb(
		`SELECT c.payload, c.created_at FROM workflow_events c
		  WHERE c.task_id = ? AND c.kind = ? AND c.ref_id = (
		    SELECT f.ref_id FROM workflow_events f
		     WHERE f.task_id = ? AND f.kind = ? AND (f.payload::jsonb ->> 'agent') = ? AND (f.payload::jsonb ->> 'stage') = ?
		     ORDER BY f.created_at DESC LIMIT 1)
		  ORDER BY c.created_at DESC LIMIT 1`),
		taskID, EventRunnerStopped, taskID, EventAgentRunFinished, agent, string(stage)).Scan(&raw, &at)
	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			logx.Warn(err, "task.log.read_runner_cut", "task", taskID)
		}
		return RunnerCut{}, false
	}
	var c RunnerCut
	if json.Unmarshal([]byte(raw), &c) != nil || c.Reason == "" {
		return RunnerCut{}, false
	}
	c.At = at.UTC()
	return c, true
}

func (d *Dispatcher) applyRunnerCutNotice(ctx context.Context, env map[string]string, t *Task, stage Stage,
	agentName string, opts launchOpts,
) {
	if opts.Session == "" {
		return
	}
	c, ok := d.store.LastRunnerCut(ctx, t.ID, agentName, stage)
	if !ok {
		return
	}
	msg := opts.Message
	if msg == "" {
		if turns := env["MAX_TURNS"]; turns != "" {
			msg = i18n.Text("task.prompts.resume_continue_turns", "turns", turns)
		} else {
			msg = i18n.Text("task.prompts.resume_continue")
		}
	}
	env["RESUME_MESSAGE"] = c.Notice() + msg
}
