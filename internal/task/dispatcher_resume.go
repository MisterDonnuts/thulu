package task

import (
	"context"
	"encoding/json"
	"log"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
)

func (d *Dispatcher) ResumeEndedRuns(ctx context.Context) {
	ids, err := d.store.tasksWithStatus(ctx, StatusRunning)
	if err != nil {
		logx.Warn(err, "task.log.list_running")
		return
	}
	var wg sync.WaitGroup
	for _, id := range ids {
		wg.Go(func() { d.resumeEndedRun(ctx, id) })
	}
	wg.Wait()
}

func (d *Dispatcher) resumeEndedRun(ctx context.Context, taskID string) {
	t, err := d.store.Get(ctx, taskID)
	if err != nil {
		logx.Warn(err, "task.log.resume_ended_run", "task", taskID)
		return
	}
	if t.Status != StatusRunning || t.ArchivedAt != nil {
		return
	}
	if _, _, alive := d.liveRun(t); alive || d.RunInFlight(taskID) {
		return
	}
	if d.store.hasTaskEvent(ctx, taskID, EventRunOutlived, t.CurrentInstance) {
		d.launchDeferred(ctx, taskID)
		return
	}
	if _, stage, ok := parseTaskInstanceID(t.CurrentInstance); ok {
		d.resumeEndedStage(ctx, t, stage)
		return
	}
	if _, stage, ok := parseAuditInstanceID(t.CurrentInstance); ok {
		d.resumeEndedAudit(ctx, t, stage)
	}
}

func (d *Dispatcher) resumeEndedStage(ctx context.Context, t *Task, stage Stage) {
	var p struct {
		ContainerID string             `json:"container_id"`
		Agent       string             `json:"agent"`
		OutputDir   string             `json:"output_dir"`
		Exit        int                `json:"exit"`
		Outcome     string             `json:"outcome"`
		Artifacts   int                `json:"artifacts"`
		Flags       int                `json:"flags"`
		StoppedBy   *string            `json:"stopped_by"`
		NoAdvance   bool               `json:"no_advance"`
		Locked      *lockedTestsResult `json:"locked_tests"`
	}
	if !d.endedBeforeBoot(ctx, t, EventAgentRunFinished, &p) || p.ContainerID != t.CurrentRunID {
		return
	}
	kind := d.store.RunLaunchKind(ctx, t.CurrentInstance)
	opts := kind.postRunOpts()
	opts.NoAdvance = opts.NoAdvance || p.NoAdvance
	opts.TaskStage = d.replayTaskStage(ctx, t.ID, t.CurrentInstance, kind)
	run := endedRun{
		Agent: p.Agent, ContainerID: p.ContainerID, Instance: t.CurrentInstance, OutputDir: p.OutputDir,
		Exit: p.Exit, Outcome: p.Outcome, Posted: p.Artifacts, Flags: p.Flags, Stopped: p.StoppedBy != nil,
		Locked: lockedTestsResult{Unchecked: true},
	}
	if p.Locked != nil {
		run.Locked = *p.Locked
	}
	d.logResumed(t, stage)
	d.settleStageRun(d.asRunStarter(ctx, t.ID, t.CurrentInstance), t.ID, t, stage, run, opts)
}

func (d *Dispatcher) resumeEndedAudit(ctx context.Context, t *Task, stage Stage) {
	var p struct {
		ContainerID string `json:"container_id"`
		OutputDir   string `json:"output_dir"`
		Exit        int    `json:"exit"`
	}
	if !d.endedBeforeBoot(ctx, t, EventAuditorRunFinished, &p) || p.ContainerID != t.CurrentRunID {
		return
	}
	started, ok := d.auditStarted(ctx, t.CurrentInstance)
	if !ok {
		return
	}
	if p.OutputDir == "" {
		p.OutputDir = started.OutputDir
	}
	d.logResumed(t, stage)
	d.settleAudit(d.asRunStarter(ctx, t.ID, started.Audited.Instance), t.ID, stage, started.Audited,
		p.ContainerID, t.CurrentInstance, p.OutputDir, p.Exit)
}

func (d *Dispatcher) endedBeforeBoot(ctx context.Context, t *Task, kind EventKind, payload any) bool {
	raw, at, ok := d.store.instanceEvent(ctx, kind, t.CurrentInstance)
	return ok && at.Before(d.bootedAt) && json.Unmarshal(raw, payload) == nil
}

func (d *Dispatcher) asRunStarter(ctx context.Context, taskID, instanceID string) context.Context {
	who, err := d.store.RunTriggeredBy(ctx, taskID, instanceID)
	logx.Warn(err, "task.log.resume_ended_run", "task", taskID)
	return WithTriggeredBy(ctx, who)
}

func (d *Dispatcher) logResumed(t *Task, stage Stage) {
	log.Printf("[task] %s", i18n.Log("task.log.resuming_ended_run",
		"task", t.ID, "instance", t.CurrentInstance, "stage", stage, "since", d.bootedAt.Format(time.RFC3339)))
}
