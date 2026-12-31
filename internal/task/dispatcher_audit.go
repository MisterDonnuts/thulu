package task

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"time"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/types"
)

type auditedRun struct {
	Agent     string   `json:"agent"`
	Instance  string   `json:"instance"`
	OutputDir string   `json:"output_dir"`
	Exit      int      `json:"exit"`
	NoAdvance bool     `json:"no_advance,omitempty"`
	Signals   []string `json:"signals,omitempty"`
}

const auditInstanceAnchor = "-audit-"

func (d *Dispatcher) wantsAudit(ctx context.Context, t *Task, stage Stage, run *auditedRun, opts postRunOpts,
	facts auditFacts,
) (*types.AgentType, bool) {
	if opts.NoAudit || canceledExit(run.Exit) {
		return nil, false
	}
	agentType := d.launcher.FindAgentType(t.WorkspaceID, run.Agent)
	if agentType == nil || !agentType.Auditor.RunsForStage(string(stage)) {
		return nil, false
	}
	if agentType.Auditor.EffectiveMode() != types.AuditorModeSignals {
		return agentType, true
	}
	d.gatherAuditFacts(ctx, t, stage, run, agentType.Auditor, &facts)
	checks := auditSignals(facts)
	if run.Signals = auditSignalNames(checks); len(run.Signals) > 0 {
		return agentType, true
	}
	logx.Warn(d.store.RecordEvent(ctx, t.ID, EventAuditorSkipped, run.Instance, "octopus",
		i18n.Text("task.comments.auditor_skipped_event", "stage", stage, "agent", run.Agent, "checks", auditCheckNames(checks)),
		map[string]any{
			"stage":       string(stage),
			"agent":       run.Agent,
			"instance_id": run.Instance,
			"checks":      checks,
		}), "task.log.record_auditor_skipped", "task", t.ID)
	return nil, false
}

func (d *Dispatcher) gatherAuditFacts(ctx context.Context, t *Task, stage Stage, run *auditedRun, spec *types.AuditorSpec, f *auditFacts) {
	f.Risk, _ = d.store.LatestFlowSpec(ctx, t.ID)
	f.PersonRelaunch = d.store.RelaunchedWithReason(ctx, t.ID, stage, run.Instance)
	cur := t
	if fresh, err := d.store.Get(ctx, t.ID); err == nil && fresh != nil {
		cur = fresh
	}
	setBy := auth.Author{Name: run.Agent, Agent: true}.Label()
	for _, sk := range cur.StageSkips {
		if sk.By == setBy {
			f.AgentSkips = append(f.AgentSkips, sk.Stage)
		}
	}
	if d.projects == nil || len(cur.ProjectIDs) == 0 {
		return
	}
	diff := &diffFacts{}
	diff.MaxLines, diff.MaxFiles = spec.DiffBudget()
	owner := cur.SandboxRootID()
	for _, pid := range cur.ProjectIDs {
		if d.projectRunsOnRunner(ctx, pid) {
			diff.Unread = "runner"
			continue
		}
		got, err := d.projects.WorktreeBranchDiff(ctx, pid, owner)
		if err != nil {
			log.Printf("[task] %s", i18n.Log("task.log.audit_diff_unread", "task", t.ID, "project", pid, "err", err))
			if diff.Unread == "" {
				diff.Unread = err.Error()
			}
			continue
		}
		for _, file := range got.Files {
			diff.Files = append(diff.Files, diffFile{Path: file.Path, Added: file.Added, Deleted: file.Deleted})
		}
		diff.Suppressions = append(diff.Suppressions, got.Suppressions...)
	}
	f.Diff = diff
}

func (d *Dispatcher) auditorAgentType(ctx context.Context, workspaceID string, agentType *types.AgentType, stage Stage) *types.AgentType {
	eng := agentType.Auditor.EngineForStage(string(stage))
	if eng == "" || eng == d.runEngine(ctx, workspaceID, agentType, agentType.Name) {
		return agentType
	}
	view := *agentType
	view.Engine, view.Model, view.Effort = eng, "", ""
	view.Image, view.Dir = "", ""
	view.IgnoreLLMBinding = true
	return &view
}

func auditorRunScope(t *Task, stage Stage, view *types.AgentType, audited string) auth.RunScope {
	scope := auth.RunScope{TaskID: t.ID, Agent: auth.AuditorAgent, Stage: string(stage), LLMAgent: audited}
	if view.IgnoreLLMBinding {
		scope.LLMEngine = view.Engine
	}
	return scope
}

func buildAuditorEnv(t *Task, stage Stage, instanceID, baseURL string, agentType *types.AgentType, run auditedRun) map[string]string {
	env := buildStageEnv(t, stage, run.Agent, instanceID, baseURL, agentType, "")
	delete(env, "MCP_TOOLS")
	delete(env, "SKILLS")
	applyAuditorEnv(env, agentType.Auditor, string(stage))
	env["AUDIT_ONLY"] = "1"
	env["AUDITED_INSTANCE"] = run.Instance
	env["AUDITED_AGENT"] = run.Agent
	env["AUDITED_EXIT"] = fmt.Sprint(run.Exit)
	return env
}

func (d *Dispatcher) launchAuditor(ctx context.Context, t *Task, stage Stage, agentType *types.AgentType, run auditedRun) bool {
	slotWS := t.WorkspaceID
	if err := d.slots.acquire(ctx, slotWS); err != nil {
		return false
	}
	instanceID := types.SanitizeContainerName(fmt.Sprintf(
		"%s%s%s-%s-%d", run.Agent, auditInstanceAnchor, t.ID, stage, time.Now().UnixMilli()))
	agentType = d.auditorAgentType(ctx, t.WorkspaceID, agentType, stage)
	env := buildAuditorEnv(t, stage, instanceID, d.agentBaseURL, agentType, run)
	runKeyID := d.mintRunKey(ctx, env, t, auditorRunScope(t, stage, agentType, run.Agent))
	failed := func(err error) bool {
		d.revokeRunKey(ctx, runKeyID)
		d.systemComment(ctx, t.ID, NoteOf("task.comments.auditor_launch_failed",
			"stage", d.stageNote(t, stage), "err", err))
		d.block(ctx, t.ID, stage, BlockInfo{Cause: BlockAuditorFailed, Agent: run.Agent})
		return true
	}
	if err := d.applyLLMAuth(ctx, env, t.WorkspaceID, agentType, run.Agent, t); err != nil {
		d.slots.release(slotWS)
		return failed(err)
	}
	wtMounts, _ := d.buildStageMounts(ctx, t, stage)
	audited := *t
	audited.Stage = stage
	claim := &heldClaim{}
	defer claim.done()
	started, err := d.launchWithRoom(ctx, roomRun{
		ws: slotWS, gate: d.slots,
		launch: func(lctx context.Context) (launched, error) {
			release, cerr := d.claimLaunch(lctx, &audited)
			if cerr != nil {
				return launched{}, cerr
			}
			cid, iid, out, lerr := d.launcher.LaunchForStage(lctx, t, stage, agentType, env, wtMounts, nil, true)
			if lerr != nil {
				release()
			} else {
				claim.hold(release)
			}
			return launched{containerID: cid, instanceID: iid, outputDir: out}, lerr
		},
		parked: func(why error) {
			d.systemComment(ctx, t.ID, NoteOf("task.comments.auditor_queued",
				"stage", d.stageNote(t, stage), "reason", why, "minutes", d.maxQueueMinutes()))
		},
		wanted: func(wctx context.Context) bool {
			cur, gerr := d.store.Get(wctx, t.ID)
			return gerr == nil && cur.Stage == stage
		},
	})
	if errors.Is(err, errRoomDropped) {
		d.revokeRunKey(ctx, runKeyID)
		return true
	}
	if isRunBusy(err) || errors.Is(err, errLaunchStale) {
		d.revokeRunKey(ctx, runKeyID)
		if cur, gerr := d.store.GetRow(ctx, t.ID); gerr == nil {
			d.discardOutlivedRun(ctx, cur, outlivedRun{Stage: stage, Agent: run.Agent, Instance: run.Instance, Exit: run.Exit})
		}
		return true
	}
	if err != nil {
		return failed(err)
	}
	containerID, instID, outputDir := started.containerID, started.instanceID, started.outputDir

	_, updErr := d.store.UpdateIfStage(ctx, t.ID, stage, Patch{CurrentRunID: &containerID, CurrentInstance: &instID})
	logx.Warn(updErr, "task.log.point_task_at_auditor", "task", t.ID)
	claim.done()
	logx.Warn(d.store.RecordEvent(ctx, t.ID, EventAuditorRunStarted, instID, auth.AuditorAgent,
		i18n.Text("task.comments.auditor_run_started_event", "stage", stage, "agent", run.Agent),
		map[string]any{
			"container_id": containerID,
			"instance_id":  instID,
			"stage":        string(stage),
			"output_dir":   outputDir,
			"audited":      run,
		}), "task.log.record_auditor_started", "task", t.ID)

	stopDeadline := d.armDeadline(ctx, t.WorkspaceID, t.ID, containerID, func(minutes int) {
		d.systemComment(ctx, t.ID, NoteOf("task.comments.run_deadline_exceeded",
			"stage", d.stageNote(t, stage), "agent", auth.AuditorAgent, "minutes", minutes, "instance", instID))
	})
	d.launcher.OnExit(ctx, containerID, func(exitCode int, finalOutputDir, _ string) {
		stopDeadline()
		d.slots.release(slotWS)
		d.room.kick(slotWS)
		d.revokeRunKey(ctx, runKeyID)
		if finalOutputDir == "" {
			finalOutputDir = outputDir
		}
		d.reapRunSandbox(ctx, t.ID, instID)
		d.freeAfterRun(ctx, t.ID, instID)
		d.finishAudit(ctx, t.ID, stage, run, containerID, instID, finalOutputDir, exitCode)
	})
	return true
}

func (d *Dispatcher) finishAudit(
	ctx context.Context, taskID string, stage Stage, run auditedRun,
	containerID, instanceID, outputDir string, exitCode int,
) {
	d.postAuditArtifacts(ctx, taskID, instanceID, outputDir)
	d.recordAuditorPromptEvent(ctx, taskID, instanceID, containerID, run.Agent, string(stage), outputDir)
	logx.Warn(d.store.RecordEvent(ctx, taskID, EventAuditorRunFinished, instanceID, auth.AuditorAgent,
		i18n.Text("task.comments.auditor_run_finished_event", "stage", stage, "code", exitCode),
		map[string]any{
			"container_id": containerID,
			"instance_id":  instanceID,
			"stage":        string(stage),
			"output_dir":   outputDir,
			"exit":         exitCode,
			"audited":      run.Instance,
		}), "task.log.record_auditor_finished", "task", taskID)
	d.settleAudit(ctx, taskID, stage, run, containerID, instanceID, outputDir, exitCode)
}

func (d *Dispatcher) settleAudit(
	ctx context.Context, taskID string, stage Stage, run auditedRun,
	containerID, instanceID, outputDir string, exitCode int,
) {
	t, err := d.store.Get(ctx, taskID)
	logx.Warn(err, "task.log.finish_audit_get_task", "task", taskID)
	if runOutlived(t, stage, containerID) {
		d.discardOutlivedRun(ctx, t, outlivedRun{
			Stage: stage, Agent: run.Agent, Instance: instanceID, ContainerID: containerID, Exit: exitCode, Auditor: true,
		})
		return
	}
	if canceledExit(exitCode) {
		run.Exit = exitCode
		d.finishStageRun(ctx, taskID, t, stage, run, stageVerdict{})
		return
	}
	verdict := d.auditorVerdict(ctx, taskID, instanceID, outputDir)
	if verdict.Verdict == "" {
		note := NoteOf("task.comments.auditor_no_verdict",
			"stage", d.stageNote(t, stage), "code", exitCode, "instance", instanceID)
		wsID := ""
		if t != nil {
			wsID = t.WorkspaceID
		}
		d.systemComment(ctx, taskID, note.Then(d.engineFailureNotice(wsID, run.Agent, containerID, outputDir)))
		d.block(ctx, taskID, stage, BlockInfo{Cause: BlockAuditorNoVerdict, Agent: run.Agent})
		return
	}
	d.finishStageRun(ctx, taskID, t, stage, run, verdict)
}

func canceledExit(code int) bool { return code == 130 || code == 143 }

func (d *Dispatcher) postAuditArtifacts(ctx context.Context, taskID, instanceID, outputDir string) {
	if _, err := os.Stat(filepath.Join(outputDir, "feedback.posted")); err != nil {
		if body, ok := readFile(outputDir, "feedback.md"); ok {
			_, err := d.store.AddReport(ctx, taskID, SourceAuditor, auth.AuditorAgent, ReportKindAuditorFeedback, "", body, instanceID)
			logx.Warn(err, "task.log.add_auditor_feedback", "task", taskID)
		}
	}
	if _, err := os.Stat(filepath.Join(outputDir, "auditor-comment.posted")); err != nil {
		if body, ok := readFile(outputDir, "auditor-comment.md"); ok {
			_, err := d.store.AddComment(ctx, taskID, SourceAuditor, auth.AuditorAgent, body)
			logx.Warn(err, "task.log.add_auditor_comment", "task", taskID)
		}
	}
}

type auditStart struct {
	OutputDir string     `json:"output_dir"`
	Audited   auditedRun `json:"audited"`
}

func (d *Dispatcher) auditStarted(ctx context.Context, instanceID string) (auditStart, bool) {
	var started auditStart
	raw, ok := d.store.EventPayloadForInstance(ctx, EventAuditorRunStarted, instanceID)
	if !ok || json.Unmarshal(raw, &started) != nil || started.Audited.Agent == "" {
		return auditStart{}, false
	}
	return started, true
}

func (d *Dispatcher) reconcileAudit(ctx context.Context, e ExitedTaskAgent, taskID string, stage Stage) {
	started, ok := d.auditStarted(ctx, e.InstanceID)
	if !ok {
		started.Audited = auditedRun{Agent: e.AgentType}
	}
	d.finishAudit(ctx, taskID, stage, started.Audited, e.ContainerID, e.InstanceID, e.OutputDir, e.ExitCode)
}

func IsAuditInstanceFor(instanceID, taskID, stage string) bool {
	gotTask, gotStage, ok := parseAuditInstanceID(instanceID)
	return ok && gotTask == taskID && string(gotStage) == stage
}

func parseAuditInstanceID(instanceID string) (taskID string, stage Stage, ok bool) {
	return parseStageInstanceID(instanceID, auditInstanceAnchor)
}
