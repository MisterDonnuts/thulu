package task

import (
	"context"
	"errors"
	"log"

	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
)

type errRunBusy struct {
	RunID string
	Stage Stage
}

func (e *errRunBusy) Error() string {
	return i18n.Log("task.errors.run_busy", "stage", e.Stage)
}

func (d *Dispatcher) liveRun(t *Task) (runID string, stage Stage, ok bool) {
	if t == nil || t.CurrentRunID == "" || !d.launcher.ContainerAlive(t.CurrentRunID) {
		return "", "", false
	}
	if _, s, parsed := parseTaskInstanceID(t.CurrentInstance); parsed {
		return t.CurrentRunID, s, true
	}
	if _, s, parsed := parseAuditInstanceID(t.CurrentInstance); parsed {
		return t.CurrentRunID, s, true
	}
	return t.CurrentRunID, "", true
}

func runOutlived(t *Task, launchedIn Stage, runID string) bool {
	if t == nil {
		return false
	}
	if launchedIn != "" && t.Stage != launchedIn {
		return true
	}
	return t.CurrentRunID != "" && runID != "" && t.CurrentRunID != runID
}

type outlivedRun struct {
	Stage       Stage
	Agent       string
	Instance    string
	ContainerID string
	Exit        int
	Auditor     bool
}

func (d *Dispatcher) discardOutlivedRun(ctx context.Context, t *Task, run outlivedRun) {
	key := "task.comments.run_outlived"
	if run.Auditor {
		key = "task.comments.auditor_outlived"
	}
	d.systemComment(ctx, t.ID, NoteOf(key,
		"agent", run.Agent, "stage", d.stageNote(t, run.Stage), "now", d.stageNote(t, t.Stage)))
	logx.Warn(d.store.RecordEvent(ctx, t.ID, EventRunOutlived, run.Instance, "octopus",
		i18n.Text("task.comments.run_outlived_event", "agent", run.Agent, "stage", run.Stage, "now", t.Stage),
		map[string]any{
			"agent":          run.Agent,
			"stage":          string(run.Stage),
			"task_stage":     string(t.Stage),
			"instance_id":    run.Instance,
			"container_id":   run.ContainerID,
			"current_run_id": t.CurrentRunID,
			"exit":           run.Exit,
			"auditor":        run.Auditor,
		}), "task.log.record_run_outlived", "task", t.ID)
	log.Printf("[task] %s", i18n.Log("task.log.run_outlived",
		"task", t.ID, "instance", run.Instance, "stage", run.Stage, "now", t.Stage))
	d.launchDeferred(ctx, t.ID)
}

func (d *Dispatcher) deferStageLaunch(ctx context.Context, t *Task, stage Stage, agent string, busy *errRunBusy) {
	if busy.RunID != "" {
		d.setStatus(ctx, t.ID, StatusRunning)
	}
	d.systemComment(ctx, t.ID, NoteOf("task.comments.stage_launch_deferred",
		"agent", agent, "stage", d.stageNote(t, stage), "busy", d.stageNote(t, busy.Stage)))
	logx.Warn(d.store.RecordEvent(ctx, t.ID, EventStageLaunchDeferred, busy.RunID, "octopus",
		i18n.Text("task.comments.stage_launch_deferred_event", "agent", agent, "stage", stage),
		map[string]string{"agent": agent, "stage": string(stage), "waiting_for": busy.RunID, "busy_stage": string(busy.Stage)}),
		"task.log.record_launch_deferred", "task", t.ID)
}

func (d *Dispatcher) launchDeferred(ctx context.Context, taskID string) {
	t, err := d.store.Get(ctx, taskID)
	if err != nil || t == nil {
		logx.Warn(err, "task.log.launch_deferred_get_task", "task", taskID)
		return
	}
	if !d.store.DeferredLaunchPending(ctx, t.ID, t.Stage) {
		return
	}
	if _, _, alive := d.liveRun(t); alive {
		return
	}
	d.writeStatus(ctx, t.ID, StatusIdle)
	t.Status = StatusIdle
	d.launchAssignedAgent(ctx, t)
}

func (d *Dispatcher) busyRun(t *Task, stage Stage) error {
	runID, runStage, alive := d.liveRun(t)
	if !alive || runStage == stage {
		return nil
	}
	return &errRunBusy{RunID: runID, Stage: runStage}
}

func asRunBusy(err error) (*errRunBusy, bool) {
	var busy *errRunBusy
	if errors.As(err, &busy) {
		return busy, true
	}
	return nil, false
}

func isRunBusy(err error) bool {
	var busy *errRunBusy
	return errors.As(err, &busy)
}

type heldClaim struct{ release func() }

func (c *heldClaim) hold(release func()) { c.release = release }

func (c *heldClaim) done() {
	if c.release != nil {
		c.release()
		c.release = nil
	}
}

func (d *Dispatcher) outlivedAfterRun(ctx context.Context, taskID string, run outlivedRun, opts postRunOpts) bool {
	launchedIn := opts.TaskStage
	if launchedIn == "" {
		launchedIn = run.Stage
	}
	fresh, err := d.store.GetRow(ctx, taskID)
	if err != nil || !runOutlived(fresh, launchedIn, run.ContainerID) {
		return false
	}
	d.discardOutlivedRun(ctx, fresh, run)
	return true
}
