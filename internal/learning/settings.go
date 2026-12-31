package learning

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

type Settings struct {
	Enabled          bool    `json:"enabled"`
	MarksEnabled     bool    `json:"marks_enabled"`
	TriggerScore     int     `json:"trigger_score"`
	CuratorProfile   string  `json:"curator_profile"`
	CuratorModel     string  `json:"curator_model"`
	MonthlyBudgetUSD float64 `json:"monthly_budget_usd"`
	MaxMarksPerRun   int     `json:"max_marks_per_run"`
	AutoApply        bool    `json:"auto_apply"`
}

func DefaultSettings() Settings {
	return Settings{
		Enabled: false, MarksEnabled: true, TriggerScore: 3, MonthlyBudgetUSD: 10, MaxMarksPerRun: 3,
	}
}

const (
	maxTriggerScore = 50
	maxMarks        = 10
	maxBudget       = 1000
)

func (s *Settings) Validate() error {
	switch {
	case s.TriggerScore < 1 || s.TriggerScore > maxTriggerScore:
		return apperr.Invalid("learning.errors.trigger_score", "max", maxTriggerScore)
	case s.MaxMarksPerRun < 0 || s.MaxMarksPerRun > maxMarks:
		return apperr.Invalid("learning.errors.max_marks", "max", maxMarks)
	case s.MonthlyBudgetUSD < 0 || s.MonthlyBudgetUSD > maxBudget:
		return apperr.Invalid("learning.errors.budget", "max", maxBudget)
	}
	return nil
}

func (s *Store) Settings(ctx context.Context, ws string) (Settings, error) {
	out := DefaultSettings()
	var raw string
	err := s.db.QueryRowContext(ctx, rb(`SELECT value FROM learning_settings WHERE workspace_id = ?`), ws).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		return DefaultSettings(), err
	}
	return out, nil
}

func (s *Store) PutSettings(ctx context.Context, ws, by string, v Settings) error {
	if err := v.Validate(); err != nil {
		return err
	}
	_, err := s.db.ExecContext(ctx, rb(`INSERT INTO learning_settings (workspace_id, value, updated_at, updated_by)
		VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id) DO UPDATE SET value = EXCLUDED.value,
		updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by`),
		ws, asJSON(v), time.Now().UTC(), by)
	return err
}

func (s *Store) EnabledWorkspaces(ctx context.Context) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT workspace_id FROM learning_settings WHERE (value ->> 'enabled')::boolean ORDER BY workspace_id`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var ws string
		if err := rows.Scan(&ws); err != nil {
			return nil, err
		}
		out = append(out, ws)
	}
	return out, rows.Err()
}

func (s *Store) LastConsolidation(ctx context.Context, ws string) (time.Time, error) {
	var at sql.NullTime
	err := s.db.QueryRowContext(ctx, rb(`SELECT consolidated_at FROM learning_settings WHERE workspace_id = ?`), ws).Scan(&at)
	if errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, nil
	}
	return at.Time, err
}

func (s *Store) MarkConsolidated(ctx context.Context, ws string, at time.Time) error {
	_, err := s.db.ExecContext(ctx, rb(`UPDATE learning_settings SET consolidated_at = ? WHERE workspace_id = ?`), at, ws)
	return err
}

const (
	autoApplyMinDecided    = 50
	autoApplyMinAcceptance = 0.8
	autoApplyMinSeenIn     = 3
)

func Trusted(st Stats) bool {
	return st.Decided >= autoApplyMinDecided && st.Acceptance > autoApplyMinAcceptance
}

func CanAutoApply(set Settings, st Stats, p *Proposal, skillUsers int) bool {
	return set.AutoApply && Trusted(st) &&
		p.SeenIn >= autoApplyMinSeenIn && p.TargetType == TargetSkill && p.Operation == OpPatch && skillUsers == 1 &&
		len(p.Warnings) == 0 && p.Confidence == ConfidenceHigh
}
