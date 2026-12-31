package task

import (
	"context"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/types"
)

func restartAfter(t *testing.T, store *Store, l *convLauncher, taskID string, kind EventKind, instance, runID string) *Dispatcher {
	t.Helper()
	ctx := t.Context()
	_, at, ok := store.instanceEvent(ctx, kind, instance)
	if !ok {
		t.Fatalf("no %s event for %s", kind, instance)
	}
	if _, err := store.db.ExecContext(ctx, store.rb(
		`DELETE FROM workflow_events WHERE task_id = ? AND created_at > ?`), taskID, at); err != nil {
		t.Fatalf("rewind events: %v", err)
	}
	if _, err := store.db.ExecContext(ctx, store.rb(
		`UPDATE tasks SET status = ?, stage = ?, current_run_id = ?, current_instance = ? WHERE id = ?`),
		string(StatusRunning), string(types.StageInProgress), runID, instance, taskID); err != nil {
		t.Fatalf("rewind task: %v", err)
	}
	l.recordingLauncher.mu.Lock()
	clear(l.recordingLauncher.alive)
	l.recordingLauncher.mu.Unlock()
	return NewDispatcher(store, l, nil, nil, nil)
}

func countEvents(t *testing.T, store *Store, taskID string, kind EventKind) int {
	t.Helper()
	events, err := store.ListEvents(t.Context(), taskID)
	if err != nil {
		t.Fatalf("events: %v", err)
	}
	n := 0
	for i := range events {
		if events[i].Kind == kind {
			n++
		}
	}
	return n
}

func TestRestartAfterARunEndedMovesTheTaskOn(t *testing.T) {
	d, store, l, tk := auditedDispatcher(t)
	l.agent.Auditor = nil
	d.launchStage(context.Background(), tk, types.StageInProgress, "developer", l.agent, launchOpts{})
	instance := l.launches()[0]["INSTANCE_ID"]
	l.exit(t, "ctr-a")
	want, _ := store.Get(t.Context(), tk.ID)
	if want.Status == StatusRunning {
		t.Fatalf("an uninterrupted run left the task running")
	}

	d2 := restartAfter(t, store, l, tk.ID, EventAgentRunFinished, instance, "ctr-a")
	d2.ResumeEndedRuns(context.Background())

	got, _ := store.Get(t.Context(), tk.ID)
	if got.Status != want.Status || got.Stage != want.Stage {
		t.Errorf("resumed task = %s in %s, want %s in %s as without the restart", got.Status, got.Stage, want.Status, want.Stage)
	}
	if n := countEvents(t, store, tk.ID, EventAgentRunFinished); n != 1 {
		t.Errorf("agent_run_finished events = %d, want 1", n)
	}
}

func TestRestartAfterARunEndedStillAuditsIt(t *testing.T) {
	d, store, l, tk := auditedDispatcher(t)
	d.launchStage(context.Background(), tk, types.StageInProgress, "developer", l.agent, launchOpts{})
	instance := l.launches()[0]["INSTANCE_ID"]
	l.exit(t, "ctr-a")

	d2 := restartAfter(t, store, l, tk.ID, EventAgentRunFinished, instance, "ctr-a")
	d2.ResumeEndedRuns(context.Background())

	launches := l.launches()
	if len(launches) != 3 {
		t.Fatalf("launches = %d, want the agent, the lost auditor and the new one", len(launches))
	}
	if a := launches[2]; a["AUDIT_ONLY"] != "1" || a["AUDITED_INSTANCE"] != instance {
		t.Errorf("resumed launch = %v, want the audit of %s", a, instance)
	}
}

func TestRestartAfterTheAuditorEndedAppliesItsVerdict(t *testing.T) {
	d, store, l, tk := auditedDispatcher(t)
	d.launchStage(context.Background(), tk, types.StageInProgress, "developer", l.agent, launchOpts{})
	l.exit(t, "ctr-a")
	audit := l.launches()[1]["INSTANCE_ID"]
	if _, err := store.AddReport(t.Context(), tk.ID, SourceAuditor, auth.AuditorAgent, ReportKindAuditorFeedback, "",
		"---\nverdict: block\n---\nfalta el test", audit); err != nil {
		t.Fatalf("add report: %v", err)
	}
	l.exit(t, "ctr-b")

	d2 := restartAfter(t, store, l, tk.ID, EventAuditorRunFinished, audit, "ctr-b")
	d2.ResumeEndedRuns(context.Background())

	got, _ := store.Get(t.Context(), tk.ID)
	if got.Status != StatusBlocked || got.Block == nil || got.Block.Cause != BlockAuditor || got.Block.Agent != "developer" {
		t.Errorf("task = %s, block %+v; want blocked by the auditor of developer", got.Status, got.Block)
	}
	if n := len(l.launches()); n != 2 {
		t.Errorf("launches = %d, want no new run", n)
	}
}

func TestResumeKeepsAContinuationFromAdvancing(t *testing.T) {
	d, store, l, tk := auditedDispatcher(t)
	l.agent.Auditor = nil
	d.launchStage(context.Background(), tk, types.StageInProgress, "developer", l.agent,
		launchOpts{Kind: LaunchStage, NoAdvance: true})
	instance := l.launches()[0]["INSTANCE_ID"]
	l.exit(t, "ctr-a")

	d2 := restartAfter(t, store, l, tk.ID, EventAgentRunFinished, instance, "ctr-a")
	d2.ResumeEndedRuns(context.Background())

	got, _ := store.Get(t.Context(), tk.ID)
	if got.Stage != types.StageInProgress || got.Status != StatusIdle {
		t.Errorf("task = %s in %s, want idle in in_progress", got.Status, got.Stage)
	}
}

func TestResumeLeavesOtherRunsAlone(t *testing.T) {
	for _, tc := range []struct {
		name  string
		setup func(d *Dispatcher, l *convLauncher)
	}{
		{"alive", func(_ *Dispatcher, l *convLauncher) {
			l.recordingLauncher.mu.Lock()
			defer l.recordingLauncher.mu.Unlock()
			l.recordingLauncher.alive["ctr-a"] = true
		}},
		{"ended in this process", func(d *Dispatcher, _ *convLauncher) { d.bootedAt = time.Now().Add(-time.Hour) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d, store, l, tk := auditedDispatcher(t)
			d.launchStage(context.Background(), tk, types.StageInProgress, "developer", l.agent, launchOpts{})
			instance := l.launches()[0]["INSTANCE_ID"]
			l.exit(t, "ctr-a")
			d2 := restartAfter(t, store, l, tk.ID, EventAgentRunFinished, instance, "ctr-a")
			tc.setup(d2, l)
			before := len(l.launches())

			d2.ResumeEndedRuns(context.Background())

			got, _ := store.Get(t.Context(), tk.ID)
			if got.Status != StatusRunning || len(l.launches()) != before {
				t.Errorf("status = %s, launches %d → %d; want the task untouched", got.Status, before, len(l.launches()))
			}
		})
	}
}

func TestResumeOfARunTheTaskMovedPastWarnsOnce(t *testing.T) {
	d, store, l, tk := auditedDispatcher(t)
	d.launchStage(context.Background(), tk, types.StageInProgress, "developer", l.agent, launchOpts{})
	instance := l.launches()[0]["INSTANCE_ID"]
	l.exit(t, "ctr-a")
	d2 := restartAfter(t, store, l, tk.ID, EventAgentRunFinished, instance, "ctr-a")
	next := types.StageTesting
	if _, err := store.Update(t.Context(), tk.ID, Patch{Stage: &next}); err != nil {
		t.Fatalf("move: %v", err)
	}

	d2.ResumeEndedRuns(context.Background())
	d2.ResumeEndedRuns(context.Background())

	if n := countEvents(t, store, tk.ID, EventRunOutlived); n != 1 {
		t.Errorf("run_outlived events = %d, want 1", n)
	}
	if got, _ := store.Get(t.Context(), tk.ID); got.Stage != types.StageTesting {
		t.Errorf("stage = %s, want testing", got.Stage)
	}
}
