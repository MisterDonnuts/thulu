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

// Resuming a session resends its whole context, and the provider caches a prompt for an hour at
// most. Only a recent, small session resumes; otherwise the stage runs fresh with the message after
// its brief (the entrypoint composes RESUME_MESSAGE).
const (
	resumeMaxIdle          = time.Hour
	resumeMaxContextTokens = 150_000
)

func runContextTokens(outputDir string) int {
	buf := readSessionLogTail(outputDir)
	if buf == nil {
		return 0
	}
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
