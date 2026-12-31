package assistant

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	dbpkg "github.com/MisterDonnuts/thulu/internal/db"
	"github.com/MisterDonnuts/thulu/internal/listpage"
	"github.com/MisterDonnuts/thulu/internal/migrate"
)

const MigrationComponent = "assistant"

const (
	DefaultRunsPerDay     = 40
	DefaultMsgsPerHour    = 6
	DefaultAnswersPerTask = 3
	MaxPendingEvents      = 50
	MaxNotes              = 8000
)

const (
	WakeStarted = "started"
	WakeSkipped = "skipped"
	WakeFailed  = "failed"
)

const (
	CauseEvents    = "events"
	CauseRequested = "requested"
	CauseHeartbeat = "heartbeat"
	CauseManual    = "manual"
)

var ErrNotFound error = apperr.NotFound("assistant.errors.not_configured")

type Config struct {
	WorkspaceID    string `json:"workspace_id"`
	RecipientOwner string `json:"recipient_owner"`
	RecipientName  string `json:"recipient_name"`
	MaxRole        string `json:"max_role"`
	RunsPerDay     int    `json:"runs_per_day"`
	MsgsPerHour    int    `json:"msgs_per_hour"`
	AnswersPerTask int    `json:"answers_per_task"`
	QuietStart     string `json:"quiet_start"`
	QuietEnd       string `json:"quiet_end"`
	Timezone       string `json:"timezone"`
	AutoConfirm    bool   `json:"auto_confirm"`

	Notes          string     `json:"notes"`
	NotesUpdatedAt *time.Time `json:"notes_updated_at,omitempty"`

	WakeAt     *time.Time `json:"wake_at,omitempty"`
	WakeReason string     `json:"wake_reason,omitempty"`
	WakeFirm   bool       `json:"wake_firm,omitempty"`
	SeenItems  []string   `json:"-"`

	PendingEvents  []Event    `json:"pending_events"`
	PendingSince   *time.Time `json:"pending_since,omitempty"`
	DroppedEvents  int        `json:"dropped_events,omitempty"`
	LastWakeAt     *time.Time `json:"last_wake_at,omitempty"`
	FailingSince   *time.Time `json:"failing_since,omitempty"`
	FailureNoticed bool       `json:"failure_noticed,omitempty"`

	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

type Event struct {
	Kind      string    `json:"kind"`
	TaskID    string    `json:"task_id,omitempty"`
	TaskTitle string    `json:"task_title,omitempty"`
	Detail    string    `json:"detail,omitempty"`
	At        time.Time `json:"at"`
}

type Settings struct {
	RecipientOwner string
	RecipientName  string
	MaxRole        string
	RunsPerDay     int
	MsgsPerHour    int
	AnswersPerTask int
	QuietStart     string
	QuietEnd       string
	Timezone       string
	AutoConfirm    bool
}

type Wake struct {
	ID          string    `json:"id"`
	WorkspaceID string    `json:"workspace_id"`
	Cause       string    `json:"cause"`
	Status      string    `json:"status"`
	Detail      string    `json:"detail,omitempty"`
	ChatID      string    `json:"chat_id,omitempty"`
	Events      int       `json:"events"`
	CreatedAt   time.Time `json:"created_at"`
}

type Store struct{ db *sql.DB }

func Migrations(_ migrate.Inspector) ([]migrate.Migration, error) {
	return []migrate.Migration{
		{ID: 1, SQL: `
			CREATE TABLE IF NOT EXISTS assistants (
				workspace_id     TEXT PRIMARY KEY,
				recipient_owner  TEXT NOT NULL DEFAULT '',
				recipient_name   TEXT NOT NULL DEFAULT '',
				max_role         TEXT NOT NULL DEFAULT '',
				runs_per_day     INTEGER NOT NULL DEFAULT 40,
				msgs_per_hour    INTEGER NOT NULL DEFAULT 6,
				notes            TEXT NOT NULL DEFAULT '',
				notes_updated_at TIMESTAMPTZ,
				wake_at          TIMESTAMPTZ,
				wake_reason      TEXT NOT NULL DEFAULT '',
				pending_events   TEXT NOT NULL DEFAULT '[]',
				pending_since    TIMESTAMPTZ,
				dropped_events   INTEGER NOT NULL DEFAULT 0,
				last_wake_at     TIMESTAMPTZ,
				failing_since    TIMESTAMPTZ,
				failure_noticed  BOOLEAN NOT NULL DEFAULT FALSE,
				created_at       TIMESTAMPTZ NOT NULL,
				updated_at       TIMESTAMPTZ NOT NULL
			);
			CREATE TABLE IF NOT EXISTS assistant_wakes (
				id           TEXT PRIMARY KEY,
				workspace_id TEXT NOT NULL,
				cause        TEXT NOT NULL,
				status       TEXT NOT NULL,
				detail       TEXT NOT NULL DEFAULT '',
				chat_id      TEXT NOT NULL DEFAULT '',
				events       INTEGER NOT NULL DEFAULT 0,
				created_at   TIMESTAMPTZ NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_assistant_wakes_ws ON assistant_wakes(workspace_id, created_at DESC)`},
		{ID: 2, SQL: `ALTER TABLE assistants ADD COLUMN IF NOT EXISTS answers_per_task INTEGER NOT NULL DEFAULT 3`},
		{ID: 3, SQL: `
			ALTER TABLE assistants ADD COLUMN IF NOT EXISTS quiet_start TEXT NOT NULL DEFAULT '';
			ALTER TABLE assistants ADD COLUMN IF NOT EXISTS quiet_end   TEXT NOT NULL DEFAULT '';
			ALTER TABLE assistants ADD COLUMN IF NOT EXISTS timezone    TEXT NOT NULL DEFAULT '';
			ALTER TABLE assistants ADD COLUMN IF NOT EXISTS wake_firm   BOOLEAN NOT NULL DEFAULT FALSE;
			ALTER TABLE assistants ADD COLUMN IF NOT EXISTS seen_items  TEXT NOT NULL DEFAULT '[]'`},
		{ID: 4, SQL: `
			CREATE TABLE IF NOT EXISTS assistant_goals (
				id           TEXT PRIMARY KEY,
				workspace_id TEXT NOT NULL,
				title        TEXT NOT NULL,
				plan         TEXT NOT NULL DEFAULT '',
				board_id     TEXT NOT NULL DEFAULT '',
				status       TEXT NOT NULL,
				summary      TEXT NOT NULL DEFAULT '',
				created_at   TIMESTAMPTZ NOT NULL,
				updated_at   TIMESTAMPTZ NOT NULL,
				closed_at    TIMESTAMPTZ
			);
			CREATE INDEX IF NOT EXISTS idx_assistant_goals_ws ON assistant_goals(workspace_id, status, created_at DESC);
			CREATE TABLE IF NOT EXISTS assistant_goal_tasks (
				goal_id    TEXT NOT NULL REFERENCES assistant_goals(id) ON DELETE CASCADE,
				task_id    TEXT NOT NULL,
				created_at TIMESTAMPTZ NOT NULL,
				PRIMARY KEY (goal_id, task_id)
			);
			CREATE INDEX IF NOT EXISTS idx_assistant_goal_tasks_task ON assistant_goal_tasks(task_id)`},
		{ID: 5, SQL: `ALTER TABLE assistants ADD COLUMN IF NOT EXISTS auto_confirm BOOLEAN NOT NULL DEFAULT FALSE`},
	}, nil
}

func NewStore(db *sql.DB) (*Store, error) {
	migrations, err := Migrations(migrate.DBInspector(context.Background(), db))
	if err == nil {
		err = migrate.Run(context.Background(), db, MigrationComponent, migrations)
	}
	if err != nil {
		return nil, apperr.Wrap(err, "assistant.errors.schema")
	}
	return &Store{db: db}, nil
}

func (s *Store) DB() *sql.DB { return s.db }

func (s *Store) rb(q string) string { return dbpkg.Rebind(q) }

const configCols = `workspace_id, recipient_owner, recipient_name, max_role, runs_per_day,
	msgs_per_hour, answers_per_task, notes, notes_updated_at, wake_at, wake_reason, pending_events,
	pending_since, dropped_events, last_wake_at, failing_since, failure_noticed, created_at, updated_at,
	quiet_start, quiet_end, timezone, wake_firm, seen_items, auto_confirm`

type rowScanner interface{ Scan(dest ...any) error }

func scanConfig(sc rowScanner) (*Config, error) {
	var (
		c                                       Config
		notesAt, wakeAt, pendingSince, lastWake sql.NullTime
		failing                                 sql.NullTime
		pending, seen                           string
	)
	if err := sc.Scan(&c.WorkspaceID, &c.RecipientOwner, &c.RecipientName, &c.MaxRole,
		&c.RunsPerDay, &c.MsgsPerHour, &c.AnswersPerTask, &c.Notes, &notesAt, &wakeAt, &c.WakeReason, &pending,
		&pendingSince, &c.DroppedEvents, &lastWake, &failing, &c.FailureNoticed,
		&c.CreatedAt, &c.UpdatedAt, &c.QuietStart, &c.QuietEnd, &c.Timezone, &c.WakeFirm, &seen, &c.AutoConfirm); err != nil {
		return nil, err
	}
	c.NotesUpdatedAt = timePtr(notesAt)
	c.WakeAt = timePtr(wakeAt)
	c.PendingSince = timePtr(pendingSince)
	c.LastWakeAt = timePtr(lastWake)
	c.FailingSince = timePtr(failing)
	c.PendingEvents = []Event{}
	if pending != "" {
		if err := json.Unmarshal([]byte(pending), &c.PendingEvents); err != nil {
			return nil, apperr.Wrap(err, "assistant.errors.decode_events")
		}
	}
	if json.Unmarshal([]byte(seen), &c.SeenItems) != nil {
		c.SeenItems = nil
	}
	return &c, nil
}

func timePtr(t sql.NullTime) *time.Time {
	if !t.Valid {
		return nil
	}
	v := t.Time
	return &v
}

func (s *Store) Get(ctx context.Context, workspaceID string) (*Config, error) {
	c, err := scanConfig(s.db.QueryRowContext(ctx, s.rb(
		`SELECT `+configCols+` FROM assistants WHERE workspace_id = ?`), workspaceID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, apperr.Wrap(err, "assistant.errors.get")
	}
	return c, nil
}

func (s *Store) List(ctx context.Context) ([]Config, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT `+configCols+` FROM assistants ORDER BY workspace_id`))
	if err != nil {
		return nil, apperr.Wrap(err, "assistant.errors.list")
	}
	defer rows.Close()
	out := []Config{}
	for rows.Next() {
		c, err := scanConfig(rows)
		if err != nil {
			return nil, apperr.Wrap(err, "assistant.errors.list")
		}
		out = append(out, *c)
	}
	return out, apperr.Wrap(rows.Err(), "assistant.errors.list")
}

func (s *Store) PutSettings(ctx context.Context, workspaceID string, in Settings) (*Config, error) {
	if in.RunsPerDay <= 0 {
		in.RunsPerDay = DefaultRunsPerDay
	}
	if in.MsgsPerHour <= 0 {
		in.MsgsPerHour = DefaultMsgsPerHour
	}
	if in.AnswersPerTask <= 0 {
		in.AnswersPerTask = DefaultAnswersPerTask
	}
	now := time.Now().UTC()
	if _, err := s.db.ExecContext(ctx, s.rb(
		`INSERT INTO assistants (workspace_id, recipient_owner, recipient_name, max_role,
		                         runs_per_day, msgs_per_hour, answers_per_task, quiet_start, quiet_end, timezone,
		                         auto_confirm, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT (workspace_id) DO UPDATE SET
		     recipient_owner = EXCLUDED.recipient_owner, recipient_name = EXCLUDED.recipient_name,
		     max_role = EXCLUDED.max_role, runs_per_day = EXCLUDED.runs_per_day,
		     msgs_per_hour = EXCLUDED.msgs_per_hour, answers_per_task = EXCLUDED.answers_per_task,
		     quiet_start = EXCLUDED.quiet_start, quiet_end = EXCLUDED.quiet_end, timezone = EXCLUDED.timezone,
		     auto_confirm = EXCLUDED.auto_confirm, updated_at = EXCLUDED.updated_at`),
		workspaceID, in.RecipientOwner, in.RecipientName, in.MaxRole, in.RunsPerDay, in.MsgsPerHour,
		in.AnswersPerTask, in.QuietStart, in.QuietEnd, in.Timezone, in.AutoConfirm, now, now); err != nil {
		return nil, apperr.Wrap(err, "assistant.errors.put")
	}
	return s.Get(ctx, workspaceID)
}

func (s *Store) EnsureRecipient(ctx context.Context, workspaceID, owner, name string) error {
	now := time.Now().UTC()
	_, err := s.db.ExecContext(ctx, s.rb(
		`INSERT INTO assistants (workspace_id, recipient_owner, recipient_name, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?) ON CONFLICT (workspace_id) DO NOTHING`),
		workspaceID, owner, name, now, now)
	return apperr.Wrap(err, "assistant.errors.put")
}

func (s *Store) SetNotes(ctx context.Context, workspaceID, notes string) error {
	if len(notes) > MaxNotes {
		return apperr.Invalid("assistant.errors.notes_too_long", "max", MaxNotes)
	}
	return s.update(ctx,
		`UPDATE assistants SET notes = ?, notes_updated_at = ?, updated_at = ? WHERE workspace_id = ?`,
		notes, time.Now().UTC(), time.Now().UTC(), workspaceID)
}

func (s *Store) SetWake(ctx context.Context, workspaceID string, at time.Time, reason string, firm bool) (kept bool, err error) {
	res, err := s.db.ExecContext(ctx, s.rb(
		`UPDATE assistants SET wake_at = ?, wake_reason = ?, wake_firm = ?, updated_at = ?
		  WHERE workspace_id = ? AND (? OR NOT wake_firm)`),
		at.UTC(), reason, firm, time.Now().UTC(), workspaceID, firm)
	if err != nil {
		return false, apperr.Wrap(err, "assistant.errors.put")
	}
	if n, _ := res.RowsAffected(); n > 0 {
		return false, nil
	}
	if _, err := s.Get(ctx, workspaceID); err != nil {
		return false, err
	}
	return true, nil
}

func (s *Store) SetSeen(ctx context.Context, workspaceID string, items []string) error {
	if items == nil {
		items = []string{}
	}
	b, err := json.Marshal(items)
	if err != nil {
		return err
	}
	return s.update(ctx, `UPDATE assistants SET seen_items = ?, updated_at = ? WHERE workspace_id = ?`,
		string(b), time.Now().UTC(), workspaceID)
}

func (s *Store) update(ctx context.Context, q string, args ...any) error {
	res, err := s.db.ExecContext(ctx, s.rb(q), args...)
	if err != nil {
		return apperr.Wrap(err, "assistant.errors.put")
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) AddEvent(ctx context.Context, workspaceID string, ev Event) error {
	if ev.At.IsZero() {
		ev.At = time.Now().UTC()
	}
	return s.inTx(ctx, func(tx *sql.Tx) error {
		var (
			raw     string
			dropped int
		)
		err := tx.QueryRowContext(ctx, s.rb(
			`SELECT pending_events, dropped_events FROM assistants WHERE workspace_id = ? FOR UPDATE`),
			workspaceID).Scan(&raw, &dropped)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		events := []Event{}
		if raw != "" {
			if jerr := json.Unmarshal([]byte(raw), &events); jerr != nil {
				events = []Event{}
			}
		}
		events = append(events, ev)
		if over := len(events) - MaxPendingEvents; over > 0 {
			events = events[over:]
			dropped += over
		}
		b, err := json.Marshal(events)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, s.rb(
			`UPDATE assistants SET pending_events = ?, dropped_events = ?,
			        pending_since = COALESCE(pending_since, ?), updated_at = ?
			  WHERE workspace_id = ?`),
			string(b), dropped, ev.At.UTC(), time.Now().UTC(), workspaceID)
		return err
	})
}

func (s *Store) Claim(ctx context.Context, workspaceID string, requested bool, now time.Time,
) (events []Event, dropped int, reason string, err error) {
	err = s.inTx(ctx, func(tx *sql.Tx) error {
		var raw string
		if qerr := tx.QueryRowContext(ctx, s.rb(
			`SELECT pending_events, dropped_events, wake_reason FROM assistants WHERE workspace_id = ? FOR UPDATE`),
			workspaceID).Scan(&raw, &dropped, &reason); qerr != nil {
			if errors.Is(qerr, sql.ErrNoRows) {
				return ErrNotFound
			}
			return qerr
		}
		events = []Event{}
		if raw != "" {
			if json.Unmarshal([]byte(raw), &events) != nil {
				events = nil
			}
		}
		q := `UPDATE assistants SET pending_events = '[]', dropped_events = 0, pending_since = NULL,
		             last_wake_at = ?, updated_at = ?`
		if requested {
			q += `, wake_at = NULL, wake_reason = '', wake_firm = FALSE`
		} else {
			reason = ""
		}
		_, xerr := tx.ExecContext(ctx, s.rb(q+` WHERE workspace_id = ?`), now.UTC(), now.UTC(), workspaceID)
		return xerr
	})
	if err != nil && !errors.Is(err, ErrNotFound) {
		err = apperr.Wrap(err, "assistant.errors.claim")
	}
	return events, dropped, reason, err
}

func (s *Store) Restore(ctx context.Context, workspaceID string, events []Event, dropped int,
	retryAt time.Time, reason string, firm bool,
) error {
	return apperr.Wrap(s.inTx(ctx, func(tx *sql.Tx) error {
		var raw string
		if err := tx.QueryRowContext(ctx, s.rb(
			`SELECT pending_events FROM assistants WHERE workspace_id = ? FOR UPDATE`), workspaceID).Scan(&raw); err != nil {
			return err
		}
		newer := []Event{}
		if json.Unmarshal([]byte(raw), &newer) != nil {
			newer = nil
		}
		all := append(append([]Event{}, events...), newer...)
		if over := len(all) - MaxPendingEvents; over > 0 {
			all = all[over:]
			dropped += over
		}
		b, err := json.Marshal(all)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, s.rb(
			`UPDATE assistants SET pending_events = ?, dropped_events = dropped_events + ?,
			        wake_reason = CASE WHEN wake_at IS NULL THEN ? ELSE wake_reason END,
			        wake_firm = CASE WHEN wake_at IS NULL THEN ? ELSE wake_firm END,
			        wake_at = COALESCE(wake_at, ?), updated_at = ?
			  WHERE workspace_id = ?`),
			string(b), dropped, reason, firm, retryAt.UTC(), time.Now().UTC(), workspaceID)
		return err
	}), "assistant.errors.put")
}

func (s *Store) FailWake(ctx context.Context, id, detail string) error {
	_, err := s.db.ExecContext(ctx, s.rb(`UPDATE assistant_wakes SET status = ?, detail = ? WHERE id = ?`),
		WakeFailed, detail, id)
	return apperr.Wrap(err, "assistant.errors.record_wake")
}

func (s *Store) DropPending(ctx context.Context, workspaceID string, requested, restart bool, now time.Time) error {
	q := `UPDATE assistants SET pending_events = '[]', dropped_events = 0, pending_since = NULL, updated_at = ?`
	args := []any{now.UTC()}
	if restart {
		q += `, last_wake_at = ?`
		args = append(args, now.UTC())
	}
	if requested {
		q += `, wake_at = NULL, wake_reason = '', wake_firm = FALSE`
	}
	return s.update(ctx, q+` WHERE workspace_id = ?`, append(args, workspaceID)...)
}

func (s *Store) SetFailing(ctx context.Context, workspaceID string, since *time.Time, noticed bool) error {
	var at any
	if since != nil {
		at = since.UTC()
	}
	return s.update(ctx,
		`UPDATE assistants SET failing_since = ?, failure_noticed = ?, updated_at = ? WHERE workspace_id = ?`,
		at, noticed, time.Now().UTC(), workspaceID)
}

func (s *Store) RecordWake(ctx context.Context, w Wake) (*Wake, error) {
	if w.ID == "" {
		w.ID = newID("wake-")
	}
	if w.CreatedAt.IsZero() {
		w.CreatedAt = time.Now().UTC()
	}
	if _, err := s.db.ExecContext(ctx, s.rb(
		`INSERT INTO assistant_wakes (id, workspace_id, cause, status, detail, chat_id, events, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
		w.ID, w.WorkspaceID, w.Cause, w.Status, w.Detail, w.ChatID, w.Events, w.CreatedAt); err != nil {
		return nil, apperr.Wrap(err, "assistant.errors.record_wake")
	}
	_, err := s.db.ExecContext(ctx, s.rb(
		`DELETE FROM assistant_wakes WHERE workspace_id = ? AND id NOT IN (
		   SELECT id FROM assistant_wakes WHERE workspace_id = ? ORDER BY created_at DESC, id DESC LIMIT 200)`),
		w.WorkspaceID, w.WorkspaceID)
	return &w, apperr.Wrap(err, "assistant.errors.record_wake")
}

func (s *Store) ListWakes(ctx context.Context, workspaceID string, limit int, before string) ([]Wake, bool, error) {
	limit = listpage.Request{Limit: limit}.Size(20, 200)
	where, args := `workspace_id = ?`, []any{workspaceID}
	if before != "" {
		where += ` AND (created_at, id) < (SELECT created_at, id FROM assistant_wakes WHERE id = ? AND workspace_id = ?)`
		args = append(args, before, workspaceID)
	}
	rows, err := s.db.QueryContext(ctx, s.rb(
		`SELECT id, workspace_id, cause, status, detail, chat_id, events, created_at
		   FROM assistant_wakes WHERE `+where+` ORDER BY created_at DESC, id DESC LIMIT ?`), append(args, limit+1)...)
	if err != nil {
		return nil, false, apperr.Wrap(err, "assistant.errors.list_wakes")
	}
	defer rows.Close()
	out := []Wake{}
	for rows.Next() {
		var w Wake
		if err := rows.Scan(&w.ID, &w.WorkspaceID, &w.Cause, &w.Status, &w.Detail, &w.ChatID,
			&w.Events, &w.CreatedAt); err != nil {
			return nil, false, apperr.Wrap(err, "assistant.errors.list_wakes")
		}
		out = append(out, w)
	}
	if err := rows.Err(); err != nil {
		return nil, false, apperr.Wrap(err, "assistant.errors.list_wakes")
	}
	if len(out) > limit {
		return out[:limit], true, nil
	}
	return out, false, nil
}

func (s *Store) StartedSince(ctx context.Context, workspaceID string, since time.Time) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx, s.rb(
		`SELECT count(*) FROM assistant_wakes WHERE workspace_id = ? AND status = ? AND created_at >= ?`),
		workspaceID, WakeStarted, since.UTC()).Scan(&n)
	return n, apperr.Wrap(err, "assistant.errors.list_wakes")
}

func (s *Store) DeleteByWorkspace(ctx context.Context, workspaceID string) error {
	for _, table := range []string{"assistant_goals", "assistant_wakes", "assistants"} {
		if _, err := s.db.ExecContext(ctx, s.rb(`DELETE FROM `+table+` WHERE workspace_id = ?`), workspaceID); err != nil {
			return apperr.Wrap(err, "assistant.errors.put")
		}
	}
	return nil
}

func (s *Store) inTx(ctx context.Context, fn func(*sql.Tx) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		_ = tx.Rollback()
		return err
	}
	return tx.Commit()
}

func newID(prefix string) string {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		panic(apperr.Wrap(err, "assistant.errors.crypto_rand"))
	}
	return prefix + hex.EncodeToString(b)
}
