package task

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/runner"
	"github.com/MisterDonnuts/thulu/internal/types"
)

const memoryCutDetail = "the run went over its memory limit (4 GB): node used 900 MB, the whole run 4.1 GB. By program: node ×16 4.1 GB"

func finishRunAt(t *testing.T, store *Store, taskID, instance, agent string, stage Stage, ago time.Duration) {
	t.Helper()
	payload := map[string]any{"instance_id": instance, "agent": agent, "stage": string(stage)}
	if err := store.RecordEvent(t.Context(), taskID, EventAgentRunFinished, instance, "agent:"+agent, "", payload); err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.ExecContext(t.Context(), store.rb(
		`UPDATE workflow_events SET created_at = ? WHERE task_id = ? AND ref_id = ?`),
		time.Now().UTC().Add(-ago), taskID, instance); err != nil {
		t.Fatal(err)
	}
}

func TestLastRunnerCut(t *testing.T) {
	d, store, _ := newConvDispatcher(t)
	tk := &Task{WorkspaceID: testWS, Title: "task", Stage: types.StageInProgress}
	if err := store.Create(t.Context(), tk); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	d.RecordRunnerReport(ctx, tk.ID, RunnerReport{Runner: "mac", Instance: "inst-a", RunID: "run-a",
		StopReason: runner.StopMemoryLimit, Error: memoryCutDetail})
	finishRunAt(t, store, tk.ID, "inst-a", "reviewer", types.StageInProgress, 2*time.Minute)

	c, ok := store.LastRunnerCut(ctx, tk.ID, "reviewer", types.StageInProgress)
	if !ok || c.Reason != runner.StopMemoryLimit || c.Detail != memoryCutDetail || c.Runner != "mac" || !c.AgentCaused() {
		t.Fatalf("LastRunnerCut = %+v, %v; want the memory cut", c, ok)
	}
	if n := c.Notice(); !strings.Contains(n, memoryCutDetail) || !strings.Contains(n, "one at a time") {
		t.Errorf("Notice = %q, want the detail and how to avoid it", n)
	}
	if _, ok := store.LastRunnerCut(ctx, tk.ID, "reviewer", types.StageTesting); ok {
		t.Error("a cut at another stage reached this one")
	}
	if _, ok := store.LastRunnerCut(ctx, tk.ID, "developer", types.StageInProgress); ok {
		t.Error("another agent's cut reached this one")
	}

	finishRunAt(t, store, tk.ID, "inst-b", "reviewer", types.StageInProgress, time.Minute)
	if c, ok := store.LastRunnerCut(ctx, tk.ID, "reviewer", types.StageInProgress); ok {
		t.Errorf("LastRunnerCut = %+v after a run that finished, want none", c)
	}

	d.RecordRunnerReport(ctx, tk.ID, RunnerReport{Runner: "mac", Instance: "inst-c", StopReason: runner.StopDaemonLost})
	finishRunAt(t, store, tk.ID, "inst-c", "reviewer", types.StageInProgress, 0)
	if c, ok := store.LastRunnerCut(ctx, tk.ID, "reviewer", types.StageInProgress); ok {
		t.Errorf("LastRunnerCut = %+v for a lost daemon, want none: the agent could not avoid it", c)
	}
}

func TestResumedRunReadsTheRunnerCut(t *testing.T) {
	d, store, l, tk := auditedDispatcher(t)
	full := withSession(t, store, tk.ID, "sess-7", "developer", types.StageInProgress)
	d.RecordRunnerReport(t.Context(), tk.ID, RunnerReport{Runner: "mac", Instance: "inst-developer",
		StopReason: runner.StopMemoryLimit, Error: memoryCutDetail})
	finishSessionRun(t, store, tk.ID, "developer", types.StageInProgress, time.Minute, 40_000)

	if err := d.ResumeStage(context.Background(), full, "use Postgres", LaunchAnswerResume); err != nil {
		t.Fatalf("ResumeStage: %v", err)
	}
	waitFor(t, func() bool { return len(l.launches()) == 1 })
	env := l.launches()[0]
	msg := env["RESUME_MESSAGE"]
	if env["SESSION_ID"] != "sess-7" || !strings.Contains(msg, memoryCutDetail) || !strings.HasSuffix(msg, "use Postgres") {
		t.Errorf("SESSION_ID = %q, RESUME_MESSAGE = %q; want the resumed session told about the cut, then the answer",
			env["SESSION_ID"], msg)
	}
}

func TestRunnerCutNoticeWithoutAMessage(t *testing.T) {
	d, store, _ := newConvDispatcher(t)
	tk := &Task{WorkspaceID: testWS, Title: "task", Stage: types.StageInProgress}
	if err := store.Create(t.Context(), tk); err != nil {
		t.Fatal(err)
	}
	d.RecordRunnerReport(t.Context(), tk.ID, RunnerReport{Runner: "mac", Instance: "inst-a", StopReason: runner.StopDeadline})
	finishRunAt(t, store, tk.ID, "inst-a", "developer", types.StageInProgress, time.Minute)

	fresh := map[string]string{"MAX_TURNS": "30"}
	d.applyRunnerCutNotice(t.Context(), fresh, tk, types.StageInProgress, "developer", launchOpts{})
	if _, ok := fresh["RESUME_MESSAGE"]; ok {
		t.Errorf("a fresh run got %q: it reads the cut in its brief", fresh["RESUME_MESSAGE"])
	}
	resumed := map[string]string{"MAX_TURNS": "30"}
	d.applyRunnerCutNotice(t.Context(), resumed, tk, types.StageInProgress, "developer", launchOpts{Session: "s"})
	if msg := resumed["RESUME_MESSAGE"]; !strings.Contains(msg, "time limit") || !strings.HasSuffix(msg, "You have 30 more turns.") {
		t.Errorf("RESUME_MESSAGE = %q, want the time cut, then the usual way to continue", msg)
	}
}
