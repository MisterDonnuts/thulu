package task

import (
	"context"
	"database/sql"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/migrate"
	"github.com/MisterDonnuts/thulu/internal/revision"
)

const (
	TextTitle = "title"
	TextBody  = "body"
)

var textEditMigrations = []migrate.Migration{
	{ID: 64, SQL: `CREATE TABLE IF NOT EXISTS task_text_edits (
			task_id   TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
			field     TEXT NOT NULL,
			version   TEXT NOT NULL,
			author    TEXT NOT NULL,
			edited_at TIMESTAMPTZ NOT NULL,
			PRIMARY KEY (task_id, field)
		)`},
}

type TextVersion struct {
	Version string     `json:"version"`
	By      string     `json:"by,omitempty"`
	At      *time.Time `json:"at,omitempty"`
}

type TextConflict struct {
	Field     string     `json:"field"`
	Current   string     `json:"current"`
	Version   string     `json:"version"`
	ChangedBy string     `json:"changed_by,omitempty"`
	ChangedAt *time.Time `json:"changed_at,omitempty"`
}

var ErrTextChanged error = apperr.Conflict("task.errors.text_changed")

type TextConflictError struct{ Conflicts []TextConflict }

func (e *TextConflictError) Error() string { return ErrTextChanged.Error() }

func (e *TextConflictError) Unwrap() error { return ErrTextChanged }

func (t *Task) texts() map[string]string {
	return map[string]string{TextTitle: t.Title, TextBody: t.Body}
}

func (s *Store) textVersions(ctx context.Context, q rowsQueryer, t *Task) (map[string]TextVersion, error) {
	out := make(map[string]TextVersion, 2)
	for field, text := range t.texts() {
		out[field] = TextVersion{Version: revision.Of(text)}
	}
	rows, err := q.QueryContext(ctx, s.rb(`SELECT field, version, author, edited_at FROM task_text_edits WHERE task_id = ?`), t.ID)
	if err != nil {
		return out, apperr.Wrap(err, "task.errors.text_edits", "id", t.ID)
	}
	defer rows.Close()
	for rows.Next() {
		var field, version, author string
		var at time.Time
		if err := rows.Scan(&field, &version, &author, &at); err != nil {
			return out, apperr.Wrap(err, "task.errors.text_edits", "id", t.ID)
		}
		if out[field].Version == version {
			at = at.UTC()
			out[field] = TextVersion{Version: version, By: author, At: &at}
		}
	}
	return out, rows.Err()
}

func (s *Store) AnswerWith(ctx context.Context, full, written *Task) error {
	versions, err := s.textVersions(ctx, s.db, written)
	full.Title, full.Body, full.Versions = written.Title, written.Body, versions
	return err
}

func (s *Store) nextBody(ctx context.Context, tx *sql.Tx, t *Task, p Patch) (*string, error) {
	if p.editBody != nil {
		body, err := p.editBody(t.Body)
		if err != nil {
			return nil, err
		}
		p.Body = &body
	}
	return p.Body, s.checkTextVersions(ctx, tx, t, p)
}

func (s *Store) checkTextVersions(ctx context.Context, tx *sql.Tx, t *Task, p Patch) error {
	next := map[string]*string{TextTitle: p.Title, TextBody: p.Body}
	var stale []string
	for _, field := range []string{TextTitle, TextBody} {
		if next[field] != nil && revision.Stale(p.BaseVersions[field], t.texts()[field], *next[field]) {
			stale = append(stale, field)
		}
	}
	for field := range p.BaseVersions {
		if _, ok := next[field]; !ok {
			return apperr.Wrap(ErrInvalid, "task.errors.text_version_field", "field", field)
		}
	}
	if len(stale) == 0 {
		return nil
	}
	versions, err := s.textVersions(ctx, tx, t)
	if err != nil {
		return err
	}
	conflict := &TextConflictError{}
	for _, field := range stale {
		v := versions[field]
		conflict.Conflicts = append(conflict.Conflicts, TextConflict{
			Field: field, Current: t.texts()[field], Version: v.Version, ChangedBy: v.By, ChangedAt: v.At,
		})
	}
	return conflict
}

func (s *Store) recordTextEdits(ctx context.Context, tx *sql.Tx, t *Task, before map[string]string, by string) error {
	for field, text := range t.texts() {
		if text == before[field] {
			continue
		}
		if _, err := tx.ExecContext(ctx, s.rb(`INSERT INTO task_text_edits (task_id, field, version, author, edited_at)
			VALUES (?,?,?,?,?)
			ON CONFLICT (task_id, field) DO UPDATE
			   SET version = excluded.version, author = excluded.author, edited_at = excluded.edited_at`),
			t.ID, field, revision.Of(text), by, t.UpdatedAt); err != nil {
			return apperr.Wrap(err, "task.errors.text_edits", "id", t.ID)
		}
	}
	return nil
}

func (s *Store) EditBody(ctx context.Context, id, by string, edit func(body string) (string, error)) (*Task, error) {
	return s.update(ctx, id, Patch{By: by, editBody: edit}, nil)
}
