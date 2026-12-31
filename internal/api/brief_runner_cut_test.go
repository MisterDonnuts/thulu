package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/task"
)

const cutDetail = "the run went over its memory limit (4 GB): node used 900 MB, the whole run 4.1 GB. By program: node ×16 4.1 GB"

func TestBrief_TheNextRunReadsTheRunnerCut(t *testing.T) {
	t.Parallel()
	rig := newRunScopeRig(t)
	ctx, store, id := t.Context(), rig.srv.taskStore, rig.a
	inst := "developer-task-" + id + "-in_progress-1"
	if err := store.RecordEvent(ctx, id, task.EventRunnerStopped, inst, "runner:mac", "",
		task.RunnerCut{Reason: "memory_limit", Detail: cutDetail, Runner: "mac"}); err != nil {
		t.Fatal(err)
	}
	if err := store.RecordEvent(ctx, id, task.EventAgentRunFinished, inst, "agent:developer", "",
		map[string]any{"instance_id": inst, "agent": "developer", "stage": "in_progress", "exit": 137}); err != nil {
		t.Fatal(err)
	}

	read := func(path, key, token string) string {
		t.Helper()
		var w *httptest.ResponseRecorder
		if key != "" {
			w = keyDo(t, rig.h, http.MethodGet, path, key, nil)
		} else {
			w = getJSON(t, rig.h, path, token)
		}
		if w.Code != http.StatusOK {
			t.Fatalf("GET %s = %d: %s", path, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	if b := read("/tasks/"+id+"/brief", rig.keyA, ""); !strings.Contains(b, cutDetail) {
		t.Errorf("the run's brief leaves out the cut:\n%s", b)
	}
	if b := read("/tasks/"+id+"/brief", "", rig.token); strings.Contains(b, cutDetail) {
		t.Error("a person's brief carries the notice meant for the run")
	}
	if b := read("/tasks/"+id+"/brief?audit=run-1", rig.keyA, ""); strings.Contains(b, cutDetail) {
		t.Error("an audit brief carries the notice meant for the run")
	}
}

func TestLearningRunnerCuts(t *testing.T) {
	t0 := time.Date(2026, 12, 29, 10, 0, 0, 0, time.UTC)
	ev := func(kind task.EventKind, ref string, at time.Time, payload any) task.WorkflowEvent {
		raw, _ := json.Marshal(payload)
		return task.WorkflowEvent{Kind: kind, RefID: ref, CreatedAt: at, Payload: raw}
	}
	events := []task.WorkflowEvent{
		ev(task.EventAgentRunStarted, "i1", t0, map[string]string{"agent": "reviewer", "stage": "review"}),
		ev(task.EventRunnerStopped, "i1", t0.Add(time.Minute), task.RunnerCut{Reason: "memory_limit", Detail: cutDetail}),
		ev(task.EventAgentRunStarted, "i2", t0.Add(2*time.Minute), map[string]string{"agent": "reviewer", "stage": "review"}),
		ev(task.EventRunnerStopped, "i2", t0.Add(3*time.Minute), task.RunnerCut{Reason: "machine_low_disk"}),
		ev(task.EventRunnerStopped, "ghost", t0.Add(4*time.Minute), task.RunnerCut{Reason: "deadline"}),
	}
	got := runnerCuts(events, time.Time{})
	if len(got) != 1 || got[0].Agent != "reviewer" || got[0].Stage != "review" || got[0].Reason != "memory_limit" || got[0].Detail != cutDetail {
		t.Fatalf("cuts = %+v, want only the reviewer's memory cut: a full disk is the machine's, a cut with no run is unknown", got)
	}
	if got := runnerCuts(events, t0.Add(2*time.Minute)); len(got) != 0 {
		t.Errorf("cuts since an earlier review = %+v, want none", got)
	}
}
