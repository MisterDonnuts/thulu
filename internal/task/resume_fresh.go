package task

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"time"

	"github.com/MisterDonnuts/thulu/internal/engine"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
)

// Resuming an engine session sends its whole context to the model again. The provider caches a
// prompt for an hour at most; past that every token is billed at the input price, and a long session
// carries many: a person's answer 7.5 hours after the run resumed 344k tokens and cost USD 16, more
// than running the stage again with a new brief. So a message resumes the session only while it is
// recent and small; otherwise the same stage runs fresh, with the message after its brief (the
// entrypoint composes RESUME_MESSAGE onto the new prompt, the same path a lost snapshot takes).
const (
	resumeMaxIdle          = time.Hour
	resumeMaxContextTokens = 150_000
)

// runContextTokens is the context the run's last main-thread turn carried: its prompt (input and
// cache) plus what it wrote. 0 when the session log's tail holds no such turn, so only the time rule
// applies.
func runContextTokens(outputDir string) int {
	buf := readSessionLogTail(outputDir)
	if buf == nil {
		return 0
	}
	// No engine is named, as in runOutcome: a profile may have run another engine than the agent's.
	for _, name := range engine.Known() {
		eng, err := engine.Get(name)
		if err != nil {
			continue
		}
		last := 0
		for ev := range eng.ParseStream(bytes.NewReader(buf)) {
			if ev.Kind == engine.EventAssistant && ev.Usage != nil && ev.ParentToolUseID == "" {
				last = ev.Usage.PromptSize() + ev.Usage.OutputTokens
			}
		}
		if last > 0 {
			return last
		}
	}
	return 0
}

// lastSessionRun is the latest finished run of agent in stage: when its session was last active and
// how big its context was then (0 when the run did not record it). false when there is none.
func (s *Store) lastSessionRun(ctx context.Context, taskID, agent string, stage Stage) (at time.Time, contextTokens int, ok bool) {
	var raw string
	err := s.db.QueryRowContext(ctx, s.rb(
		`SELECT payload, created_at FROM workflow_events
		  WHERE task_id = ? AND kind = ? AND (payload::jsonb ->> 'agent') = ? AND (payload::jsonb ->> 'stage') = ?
		  ORDER BY created_at DESC LIMIT 1`),
		taskID, EventAgentRunFinished, agent, string(stage)).Scan(&raw, &at)
	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			logx.Warn(err, "task.log.stage_pass_read", "task", taskID, "stage", stage)
		}
		return time.Time{}, 0, false
	}
	var p struct {
		ContextTokens int `json:"context_tokens"`
	}
	_ = json.Unmarshal([]byte(raw), &p) //nolint:errcheck // a payload without the field reads as unknown
	return at.UTC(), p.ContextTokens, true
}

// resumableSession is session when resuming it is still worth it, "" for a fresh run. A session
// whose run Thulu has no record of keeps resuming: there is nothing to judge it by.
func (d *Dispatcher) resumableSession(ctx context.Context, t *Task, agent string, stage Stage, session string) string {
	if session == "" {
		return ""
	}
	at, tokens, ok := d.store.lastSessionRun(ctx, t.ID, agent, stage)
	if !ok {
		return session
	}
	idle := time.Since(at)
	if idle < resumeMaxIdle && tokens < resumeMaxContextTokens {
		return session
	}
	log.Printf("[task] %s", i18n.Log("task.log.resume_fresh", "task", t.ID, "agent", agent,
		"idle", idle.Round(time.Minute), "tokens", tokens))
	return ""
}
