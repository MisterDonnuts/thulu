package settings

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/revision"
	"github.com/MisterDonnuts/thulu/internal/types"
)

type Conflict struct {
	Setting string          `json:"setting"`
	Current json.RawMessage `json:"current"`
	Version string          `json:"version,omitempty"`
}

var ErrChanged error = apperr.Conflict("settings.errors.changed")

type ConflictError struct{ Conflicts []Conflict }

func (e *ConflictError) Error() string { return ErrChanged.Error() }

func (e *ConflictError) Unwrap() error { return ErrChanged }

func (s *Store) PutRawMany(ctx context.Context, values map[string]string) error {
	return s.PutRawManyFrom(ctx, values, nil)
}

func (s *Store) PutRawManyFrom(ctx context.Context, values, base map[string]string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	keys := slices.Sorted(maps.Keys(values))
	stale := &ConflictError{}
	for _, key := range keys {
		current, found, err := s.lockValue(ctx, tx, key)
		if err != nil {
			return err
		}
		if !revision.Stale(base[key], current, values[key]) {
			continue
		}
		c := Conflict{Setting: key}
		if found {
			c.Current, c.Version = json.RawMessage(current), revision.Of(current)
		}
		stale.Conflicts = append(stale.Conflicts, c)
	}
	if len(stale.Conflicts) > 0 {
		return stale
	}
	for _, key := range keys {
		if err := s.writeValue(ctx, tx, key, values[key]); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) lockValue(ctx context.Context, tx *sql.Tx, key string) (value string, found bool, err error) {
	err = tx.QueryRowContext(ctx, s.rb(`SELECT value FROM settings WHERE key = ? FOR UPDATE`), key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	return value, err == nil, err
}

func (s *Store) writeValue(ctx context.Context, ex execer, key, value string) error {
	_, err := ex.ExecContext(ctx, s.rb(
		`INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?)
		 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`),
		key, value, time.Now().UTC(),
	)
	return err
}

type execer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

func (s *Store) seedJSON(ctx context.Context, ex execer, key string, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	_, err = ex.ExecContext(ctx, s.rb(
		`INSERT INTO settings(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO NOTHING`),
		key, string(raw), time.Now().UTC(),
	)
	return err
}

func (s *Store) changePriorities(ctx context.Context, change func(SandboxPriorities) bool) error {
	derived := DerivePriorities(s.currentBoard())
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	err = s.seedJSON(ctx, tx, SandboxPrioritiesKey, derived)
	if err != nil {
		return err
	}
	raw, _, err := s.lockValue(ctx, tx, SandboxPrioritiesKey)
	if err != nil {
		return err
	}
	var prios SandboxPriorities
	err = json.Unmarshal([]byte(raw), &prios)
	if err != nil {
		return err
	}
	if prios == nil {
		prios = SandboxPriorities{}
	}
	if !change(prios) {
		return nil
	}
	next, err := json.Marshal(prios)
	if err != nil {
		return err
	}
	err = s.writeValue(ctx, tx, SandboxPrioritiesKey, string(next))
	if err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) AddStagePriorities(ctx context.Context, board []types.StageInfo) ([]string, error) {
	var added []string
	err := s.changePriorities(ctx, func(prios SandboxPriorities) bool {
		for id, w := range DerivePriorities(board) {
			if _, ok := prios[id]; ok {
				continue
			}
			prios[id] = w
			added = append(added, id)
		}
		return len(added) > 0
	})
	if err != nil {
		return nil, err
	}
	slices.Sort(added)
	return added, nil
}

func (s *Store) DropStagePriority(ctx context.Context, id string, inUse func() bool) error {
	return s.changePriorities(ctx, func(prios SandboxPriorities) bool {
		if _, ok := prios[id]; !ok || inUse() {
			return false
		}
		delete(prios, id)
		return true
	})
}
