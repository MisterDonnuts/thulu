package task

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/types"
)

// The context of the last main-thread turn: a subagent's turn and the result's run totals do not
// count.
func TestRunContextTokensReadsTheLastMainTurn(t *testing.T) {
	dir := t.TempDir()
	log := `{"type":"assistant","message":{"id":"m1","content":[],"usage":{"input_tokens":10,"cache_read_input_tokens":1000,"output_tokens":5}}}
{"type":"assistant","message":{"id":"m2","content":[],"usage":{"input_tokens":20,"cache_read_input_tokens":90000,"cache_creation_input_tokens":3000,"output_tokens":400}}}
{"type":"assistant","parent_tool_use_id":"toolu_1","message":{"id":"m3","content":[],"usage":{"input_tokens":5,"cache_read_input_tokens":200,"output_tokens":7}}}
{"type":"result","subtype":"success","num_turns":2,"usage":{"input_tokens":999999,"output_tokens":999999}}
`
	if err := os.WriteFile(filepath.Join(dir, "session.log"), []byte(log), 0o600); err != nil {
		t.Fatal(err)
	}
	if got, want := runContextTokens(dir), 20+90000+3000+400; got != want {
		t.Errorf("runContextTokens = %d, want %d", got, want)
	}
	if got := runContextTokens(t.TempDir()); got != 0 {
		t.Errorf("runContextTokens without a log = %d, want 0", got)
	}
}

// finishSessionRun records the run that left the session, finished ago with tokens of context.
func finishSessionRun(t *testing.T, store *Store, taskID, agent string, stage Stage, ago time.Duration, tokens int) {
	t.Helper()
	payload := map[string]any{"instance_id": "inst-" + agent, "agent": agent, "stage": string(stage)}
	if tokens > 0 {
		payload["context_tokens"] = tokens
	}
	if err := store.RecordEvent(t.Context(), taskID, EventAgentRunFinished, "inst-"+agent, "agent:"+agent, "", payload); err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.ExecContext(t.Context(), store.rb(
		`UPDATE workflow_events SET created_at = ? WHERE task_id = ? AND kind = ?`),
		time.Now().UTC().Add(-ago), taskID, EventAgentRunFinished); err != nil {
		t.Fatal(err)
	}
}

func TestResumableSession(t *testing.T) {
	for _, c := range []struct {
		name   string
		record bool
		ago    time.Duration
		tokens int
		want   string
	}{
		{"recent and small", true, 10 * time.Minute, 40_000, "sess-1"},
		{"no context recorded, recent", true, 10 * time.Minute, 0, "sess-1"},
		{"idle past the cache", true, 7*time.Hour + 30*time.Minute, 40_000, ""},
		{"context too big", true, 5 * time.Minute, 344_000, ""},
		{"no record of the run", false, 0, 0, "sess-1"},
	} {
		t.Run(c.name, func(t *testing.T) {
			d, store, _ := newConvDispatcher(t)
			tk := &Task{WorkspaceID: testWS, Title: "task", Stage: types.StageInProgress}
			if err := store.Create(t.Context(), tk); err != nil {
				t.Fatal(err)
			}
			if c.record {
				finishSessionRun(t, store, tk.ID, "developer", types.StageInProgress, c.ago, c.tokens)
			}
			if got := d.resumableSession(t.Context(), tk, "developer", types.StageInProgress, "sess-1"); got != c.want {
				t.Errorf("resumableSession = %q, want %q", got, c.want)
			}
		})
	}
}

// A person's message hours after the run ends starts the stage again, fresh, with the message: the
// session would replay its whole context uncached.
func TestConverseStartsFreshWhenTheSessionWentCold(t *testing.T) {
	d, store, l := newConvDispatcher(t)
	tk := &Task{WorkspaceID: testWS, Title: "task", Stage: types.StageTesting}
	if err := store.Create(t.Context(), tk); err != nil {
		t.Fatalf("create: %v", err)
	}
	full := withSession(t, store, tk.ID, "sess-9", "developer", types.StageInProgress)
	finishSessionRun(t, store, tk.ID, "developer", types.StageInProgress, 3*time.Hour, 60_000)

	res, err := d.Converse(context.Background(), full, "remove the console.log", "you", false)
	if err != nil {
		t.Fatalf("Converse: %v", err)
	}
	if res.Delivery != DeliveryContinuation {
		t.Fatalf("delivery = %q, want %q", res.Delivery, DeliveryContinuation)
	}
	waitFor(t, func() bool { return len(l.launches()) == 1 })
	env := l.launches()[0]
	if sid, ok := env["SESSION_ID"]; ok {
		t.Errorf("SESSION_ID = %q, want a fresh run", sid)
	}
	if env["RESUME_MESSAGE"] != "remove the console.log" || env["STAGE"] != string(types.StageInProgress) {
		t.Errorf("env = %v, want the message on a fresh run of the session's stage", env)
	}
	if env[EnvLaunchKind] != string(LaunchContinuation) {
		t.Errorf("%s = %q, want a continuation still", EnvLaunchKind, env[EnvLaunchKind])
	}
}

func TestResumeStageStartsFreshWhenTheContextIsTooBig(t *testing.T) {
	d, store, l, tk := auditedDispatcher(t)
	full := withSession(t, store, tk.ID, "sess-7", "developer", types.StageInProgress)
	finishSessionRun(t, store, tk.ID, "developer", types.StageInProgress, time.Minute, 344_000)

	if err := d.ResumeStage(context.Background(), full, "use Postgres", LaunchAnswerResume); err != nil {
		t.Fatalf("ResumeStage: %v", err)
	}
	waitFor(t, func() bool { return len(l.launches()) == 1 })
	env := l.launches()[0]
	if sid, ok := env["SESSION_ID"]; ok {
		t.Errorf("SESSION_ID = %q, want a fresh run", sid)
	}
	if env["RESUME_MESSAGE"] != "use Postgres" || env[EnvLaunchKind] != string(LaunchAnswerResume) {
		t.Errorf("env = %v, want the answer on a fresh answer_resume run", env)
	}
}
