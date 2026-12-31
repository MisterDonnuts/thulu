package runner

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"

	"github.com/google/uuid"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

func decodeEngineUpdates(raw string) ([]EngineUpdate, error) {
	if raw == "" {
		return nil, nil
	}
	var out []EngineUpdate
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return nil, apperr.Wrap(err, "runner.errors.engine_update")
	}
	return out, nil
}

func (s *Store) EngineUpdates(ctx context.Context, runnerID string) ([]EngineUpdate, error) {
	var raw string
	if err := s.db.QueryRowContext(ctx, `SELECT engine_updates FROM runners WHERE id = $1`, runnerID).Scan(&raw); err != nil {
		return nil, apperr.Wrap(err, "runner.errors.engine_update")
	}
	return decodeEngineUpdates(raw)
}

func (s *Store) changeEngineUpdates(ctx context.Context, runnerID string, change func([]EngineUpdate) []EngineUpdate) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return apperr.Wrap(err, "runner.errors.engine_update")
	}
	defer func() { _ = tx.Rollback() }()
	var raw string
	err = tx.QueryRowContext(ctx, `SELECT engine_updates FROM runners WHERE id = $1 AND revoked_at IS NULL FOR UPDATE`, runnerID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return apperr.NotFound("runner.errors.not_found", "id", runnerID)
	}
	if err != nil {
		return apperr.Wrap(err, "runner.errors.engine_update")
	}
	list, err := decodeEngineUpdates(raw)
	if err != nil {
		return err
	}
	next := ""
	if list = change(list); len(list) > 0 {
		b, merr := json.Marshal(list)
		if merr != nil {
			return apperr.Wrap(merr, "runner.errors.engine_update")
		}
		next = string(b)
	}
	if _, err := tx.ExecContext(ctx, `UPDATE runners SET engine_updates = $1 WHERE id = $2`, next, runnerID); err != nil {
		return apperr.Wrap(err, "runner.errors.engine_update")
	}
	return apperr.Wrap(tx.Commit(), "runner.errors.engine_update")
}

func (s *Store) RequestEngineUpdate(ctx context.Context, runnerID, engineName string) (EngineUpdate, error) {
	req := EngineUpdate{ID: uuid.NewString(), Engine: engineName, RequestedAt: s.now()}
	err := s.changeEngineUpdates(ctx, runnerID, func(list []EngineUpdate) []EngineUpdate {
		if i := slices.IndexFunc(list, func(u EngineUpdate) bool { return u.Engine == engineName }); i >= 0 {
			req = list[i]
			return list
		}
		return append(list, req)
	})
	return req, err
}

func (s *Store) SettleEngineUpdates(ctx context.Context, runnerID string, inv *Inventory) ([]EngineUpdate, error) {
	pending, err := s.EngineUpdates(ctx, runnerID)
	if err != nil || len(pending) == 0 {
		return nil, err
	}
	finished := func(u EngineUpdate) bool {
		st := inv.Engine(u.Engine)
		return st != nil && st.Update != nil && st.Update.ID == u.ID &&
			(st.Update.State == EngineUpdateDone || st.Update.State == EngineUpdateFailed)
	}
	if !slices.ContainsFunc(pending, finished) {
		return pending, nil
	}
	err = s.changeEngineUpdates(ctx, runnerID, func(list []EngineUpdate) []EngineUpdate {
		pending = slices.DeleteFunc(list, finished)
		return pending
	})
	return pending, err
}
