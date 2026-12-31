package learning

import (
	"context"
	"crypto/rand"
	"database/sql"
	"database/sql/driver"
	"encoding/hex"
	"encoding/json"
	"errors"
	"sort"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	dbpkg "github.com/MisterDonnuts/thulu/internal/db"
	"github.com/MisterDonnuts/thulu/internal/migrate"
)

const MigrationComponent = "learning"

func Migrations(_ migrate.Inspector) ([]migrate.Migration, error) {
	return []migrate.Migration{
		{ID: 1, SQL: `CREATE TABLE IF NOT EXISTS learning_signals (
			id           TEXT PRIMARY KEY,
			workspace_id TEXT NOT NULL,
			task_id      TEXT NOT NULL,
			run_id       TEXT NOT NULL DEFAULT '',
			session_id   TEXT NOT NULL DEFAULT '',
			agent        TEXT NOT NULL DEFAULT '',
			stage        TEXT NOT NULL DEFAULT '',
			project_id   TEXT NOT NULL DEFAULT '',
			type         TEXT NOT NULL,
			weight       INTEGER NOT NULL DEFAULT 0,
			fingerprint  TEXT NOT NULL DEFAULT '',
			evidence     JSONB NOT NULL DEFAULT '{}',
			turn         INTEGER NOT NULL DEFAULT 0,
			at           TIMESTAMPTZ NOT NULL,
			review_id    TEXT NOT NULL DEFAULT '',
			created_at   TIMESTAMPTZ NOT NULL
		);
		CREATE INDEX IF NOT EXISTS learning_signals_task ON learning_signals (workspace_id, task_id, at);
		CREATE INDEX IF NOT EXISTS learning_signals_fingerprint ON learning_signals (workspace_id, fingerprint, at);
		CREATE UNIQUE INDEX IF NOT EXISTS learning_signals_once
			ON learning_signals (task_id, type, fingerprint, session_id, turn) WHERE type <> 'mark'`},
		{ID: 2, SQL: `CREATE TABLE IF NOT EXISTS learning_run_stats (
			session_id   TEXT PRIMARY KEY,
			workspace_id TEXT NOT NULL,
			agent        TEXT NOT NULL,
			stage        TEXT NOT NULL,
			explored     INTEGER NOT NULL,
			cost_usd     DOUBLE PRECISION NOT NULL,
			at           TIMESTAMPTZ NOT NULL
		);
		CREATE INDEX IF NOT EXISTS learning_run_stats_agent ON learning_run_stats (workspace_id, agent, stage, at)`},
		{ID: 3, SQL: `CREATE TABLE IF NOT EXISTS learning_reviews (
			id            TEXT PRIMARY KEY,
			workspace_id  TEXT NOT NULL,
			task_id       TEXT NOT NULL,
			status        TEXT NOT NULL,
			score         INTEGER NOT NULL DEFAULT 0,
			since         TIMESTAMPTZ,
			model         TEXT NOT NULL DEFAULT '',
			provider      TEXT NOT NULL DEFAULT '',
			input_tokens  BIGINT NOT NULL DEFAULT 0,
			output_tokens BIGINT NOT NULL DEFAULT 0,
			cost_usd      DOUBLE PRECISION NOT NULL DEFAULT 0,
			lessons       INTEGER NOT NULL DEFAULT 0,
			error         TEXT NOT NULL DEFAULT '',
			created_at    TIMESTAMPTZ NOT NULL,
			finished_at   TIMESTAMPTZ
		);
		CREATE INDEX IF NOT EXISTS learning_reviews_task ON learning_reviews (workspace_id, task_id, created_at);
		CREATE INDEX IF NOT EXISTS learning_reviews_status ON learning_reviews (status, created_at)`},
		{ID: 4, SQL: `CREATE TABLE IF NOT EXISTS learning_proposals (
			id               TEXT PRIMARY KEY,
			workspace_id     TEXT NOT NULL,
			review_id        TEXT NOT NULL DEFAULT '',
			task_ids         JSONB NOT NULL DEFAULT '[]',
			target_type      TEXT NOT NULL,
			target           TEXT NOT NULL,
			name             TEXT NOT NULL DEFAULT '',
			operation        TEXT NOT NULL,
			title            TEXT NOT NULL,
			description      TEXT NOT NULL DEFAULT '',
			old_text         TEXT NOT NULL DEFAULT '',
			new_text         TEXT NOT NULL,
			rationale        TEXT NOT NULL DEFAULT '',
			signals          JSONB NOT NULL DEFAULT '[]',
			confidence       TEXT NOT NULL DEFAULT 'low',
			warnings         JSONB NOT NULL DEFAULT '[]',
			status           TEXT NOT NULL,
			reason           TEXT NOT NULL DEFAULT '',
			seen_in          INTEGER NOT NULL DEFAULT 1,
			text_hash        TEXT NOT NULL,
			created_at       TIMESTAMPTZ NOT NULL,
			updated_at       TIMESTAMPTZ NOT NULL,
			decided_at       TIMESTAMPTZ,
			decided_by       TEXT NOT NULL DEFAULT '',
			applied_revision BIGINT NOT NULL DEFAULT 0,
			expires_at       TIMESTAMPTZ NOT NULL
		);
		CREATE INDEX IF NOT EXISTS learning_proposals_status ON learning_proposals (workspace_id, status, created_at DESC);
		CREATE INDEX IF NOT EXISTS learning_proposals_hash ON learning_proposals (workspace_id, text_hash)`},
		{ID: 5, SQL: `CREATE TABLE IF NOT EXISTS learning_settings (
			workspace_id TEXT PRIMARY KEY,
			value        JSONB NOT NULL,
			updated_at   TIMESTAMPTZ NOT NULL,
			updated_by   TEXT NOT NULL DEFAULT '',
			consolidated_at TIMESTAMPTZ
		)`},
	}, nil
}

var (
	ErrNotFound    error = apperr.NotFound("learning.errors.not_found")
	ErrNotPending  error = apperr.Conflict("learning.errors.not_pending")
	ErrMarkLimit   error = apperr.RateLimited("learning.errors.mark_limit")
	ErrMarkInvalid error = apperr.Invalid("learning.errors.mark_invalid")
	ErrStale       error = apperr.Conflict("learning.errors.stale")
)

type Store struct{ db *sql.DB }

func NewStore(db *sql.DB) (*Store, error) {
	list, err := Migrations(migrate.DBInspector(context.Background(), db))
	if err == nil {
		err = migrate.Run(context.Background(), db, MigrationComponent, list)
	}
	if err != nil {
		return nil, apperr.Wrap(err, "learning.errors.create_tables")
	}
	return &Store{db: db}, nil
}

func (s *Store) DB() *sql.DB { return s.db }

func rb(q string) string { return dbpkg.Rebind(q) }

func newID(prefix string) string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return prefix + hex.EncodeToString(b)
}

type jsonArg struct{ v any }

func (j jsonArg) Value() (driver.Value, error) {
	b, err := json.Marshal(j.v)
	if err != nil {
		return nil, err
	}
	return string(b), nil
}

func asJSON(v any) jsonArg { return jsonArg{v} }

const signalCols = `id, workspace_id, task_id, run_id, session_id, agent, stage, project_id, type, weight,
	fingerprint, evidence, turn, at, review_id`

func scanSignal(r interface{ Scan(...any) error }) (Signal, string, error) {
	var (
		sg      Signal
		run, ev string
		typ     string
	)
	err := r.Scan(&sg.ID, &sg.WorkspaceID, &sg.TaskID, &run, &sg.SessionID, &sg.Agent, &sg.Stage, &sg.ProjectID,
		&typ, &sg.Weight, &sg.Fingerprint, &ev, &sg.Turn, &sg.At, &sg.ReviewID)
	if err != nil {
		return sg, "", err
	}
	sg.Type = SignalType(typ)
	if err := json.Unmarshal([]byte(ev), &sg.Evidence); err != nil {
		return sg, "", err
	}
	return sg, run, nil
}

func (s *Store) AddMark(ctx context.Context, sg Signal, runID string, limit int) (Signal, int, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return sg, 0, err
	}
	defer func() { _ = tx.Rollback() }()
	lock := "learning-mark:" + sg.TaskID + ":" + runID
	if _, err := tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtext($1))`, lock); err != nil {
		return sg, 0, err
	}
	var n int
	if err := tx.QueryRowContext(ctx, rb(`SELECT count(*) FROM learning_signals WHERE task_id = ? AND run_id = ? AND type = ?`),
		sg.TaskID, runID, SignalMark).Scan(&n); err != nil {
		return sg, 0, err
	}
	if n >= limit {
		return sg, 0, ErrMarkLimit
	}
	sg.ID, sg.Type = newID("sig_"), SignalMark
	if sg.At.IsZero() {
		sg.At = time.Now().UTC()
	}
	sg.Weight = Weights[SignalMark]
	sg.Fingerprint = fingerprint(string(SignalMark), normalize(sg.Evidence.Mark.Summary))
	if err := insertSignal(ctx, tx, sg, runID); err != nil {
		return sg, 0, err
	}
	return sg, limit - n - 1, tx.Commit()
}

type execer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

func insertSignal(ctx context.Context, x execer, sg Signal, runID string) error {
	_, err := x.ExecContext(ctx, rb(`INSERT INTO learning_signals (`+signalCols+`, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT DO NOTHING`),
		sg.ID, sg.WorkspaceID, sg.TaskID, runID, sg.SessionID, sg.Agent, sg.Stage, sg.ProjectID, string(sg.Type),
		sg.Weight, sg.Fingerprint, asJSON(sg.Evidence), sg.Turn, sg.At, sg.ReviewID, time.Now().UTC())
	return err
}

func (s *Store) SaveSignals(ctx context.Context, list []Signal) ([]Signal, error) {
	out := make([]Signal, 0, len(list))
	for i := range list {
		sg := list[i]
		sg.ID = newID("sig_")
		if err := insertSignal(ctx, s.db, sg, ""); err != nil {
			return nil, err
		}
		out = append(out, sg)
	}
	return out, nil
}

func (s *Store) UpdateMark(ctx context.Context, sg *Signal) error {
	_, err := s.db.ExecContext(ctx, rb(`UPDATE learning_signals SET session_id = ?, weight = ? WHERE id = ?`),
		sg.SessionID, sg.Weight, sg.ID)
	return err
}

func (s *Store) Signals(ctx context.Context, ws, taskID string, since time.Time) ([]Signal, error) {
	rows, err := s.db.QueryContext(ctx, rb(`SELECT `+signalCols+` FROM learning_signals
		WHERE workspace_id = ? AND task_id = ? AND created_at > ? ORDER BY at, id`), ws, taskID, since)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []Signal
	for rows.Next() {
		sg, _, err := scanSignal(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, sg)
	}
	return out, rows.Err()
}

func (s *Store) MarksOf(ctx context.Context, ws, taskID string, since time.Time) ([]Signal, error) {
	all, err := s.Signals(ctx, ws, taskID, since)
	if err != nil {
		return nil, err
	}
	out := all[:0]
	for i := range all {
		if all[i].Type == SignalMark {
			out = append(out, all[i])
		}
	}
	return out, nil
}

func (s *Store) AttachSignals(ctx context.Context, reviewID string, ids []string) error {
	for _, id := range ids {
		if _, err := s.db.ExecContext(ctx, rb(`UPDATE learning_signals SET review_id = ? WHERE id = ?`), reviewID, id); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) DeleteTask(ctx context.Context, taskID string) error {
	_, err := s.db.ExecContext(ctx, rb(`DELETE FROM learning_signals WHERE task_id = ?`), taskID)
	if err == nil {
		_, err = s.db.ExecContext(ctx, rb(`DELETE FROM learning_reviews WHERE task_id = ?`), taskID)
	}
	return err
}

func (s *Store) Recurrences(ctx context.Context, ws string, fingerprints []string, after time.Time, excludeTasks []string) (int, error) {
	if len(fingerprints) == 0 {
		return 0, nil
	}
	var n int
	err := s.db.QueryRowContext(ctx, rb(`SELECT count(DISTINCT task_id) FROM learning_signals
		WHERE workspace_id = ? AND at > ? AND fingerprint IN (SELECT jsonb_array_elements_text(?::jsonb))
		  AND task_id NOT IN (SELECT jsonb_array_elements_text(?::jsonb))`),
		ws, after, asJSON(fingerprints), asJSON(excludeTasks)).Scan(&n)
	return n, err
}

func (s *Store) RecordRun(ctx context.Context, ws string, r *Run) error {
	if r.SessionID == "" {
		return nil
	}
	_, err := s.db.ExecContext(ctx, rb(`INSERT INTO learning_run_stats (session_id, workspace_id, agent, stage, explored, cost_usd, at)
		VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (session_id) DO NOTHING`),
		r.SessionID, ws, r.Agent, r.Stage, Explored(r), r.CostUSD, r.Finished)
	return err
}

const baselineWindow = 90 * 24 * time.Hour

func (s *Store) Baselines(ctx context.Context, ws string) (map[string]Baseline, error) {
	rows, err := s.db.QueryContext(ctx, rb(`SELECT agent, stage, count(*),
		COALESCE(percentile_cont(0.9) WITHIN GROUP (ORDER BY cost_usd), 0),
		COALESCE(percentile_cont(0.9) WITHIN GROUP (ORDER BY explored), 0)
		FROM learning_run_stats WHERE workspace_id = ? AND at > ? GROUP BY agent, stage`),
		ws, time.Now().UTC().Add(-baselineWindow))
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := map[string]Baseline{}
	for rows.Next() {
		var (
			agent, stage string
			b            Baseline
			explore      float64
		)
		if err := rows.Scan(&agent, &stage, &b.Runs, &b.P90Cost, &explore); err != nil {
			return nil, err
		}
		b.P90Explore = int(explore)
		out[BaselineKey(agent, stage)] = b
	}
	return out, rows.Err()
}

const (
	ReviewQueued        = "queued"
	ReviewRunning       = "running"
	ReviewDone          = "done"
	ReviewFailed        = "failed"
	ReviewWaitingBudget = "waiting_budget"
)

type Review struct {
	ID           string     `json:"id"`
	WorkspaceID  string     `json:"workspace_id"`
	TaskID       string     `json:"task_id"`
	Status       string     `json:"status"`
	Score        int        `json:"score"`
	Since        *time.Time `json:"since,omitempty"`
	Model        string     `json:"model,omitempty"`
	Provider     string     `json:"provider,omitempty"`
	InputTokens  int64      `json:"input_tokens"`
	OutputTokens int64      `json:"output_tokens"`
	CostUSD      float64    `json:"cost_usd"`
	Lessons      int        `json:"lessons"`
	Error        string     `json:"error,omitempty"`
	CreatedAt    time.Time  `json:"created_at"`
	FinishedAt   *time.Time `json:"finished_at,omitempty"`
}

const reviewCols = `id, workspace_id, task_id, status, score, since, model, provider, input_tokens, output_tokens,
	cost_usd, lessons, error, created_at, finished_at`

func scanReview(r interface{ Scan(...any) error }) (Review, error) {
	var (
		rv           Review
		since, ended sql.NullTime
	)
	err := r.Scan(&rv.ID, &rv.WorkspaceID, &rv.TaskID, &rv.Status, &rv.Score, &since, &rv.Model, &rv.Provider,
		&rv.InputTokens, &rv.OutputTokens, &rv.CostUSD, &rv.Lessons, &rv.Error, &rv.CreatedAt, &ended)
	if since.Valid {
		rv.Since = &since.Time
	}
	if ended.Valid {
		rv.FinishedAt = &ended.Time
	}
	return rv, err
}

func (s *Store) CreateReview(ctx context.Context, ws, taskID string, score int, since time.Time) (Review, error) {
	rv := Review{ID: newID("lrv_"), WorkspaceID: ws, TaskID: taskID, Status: ReviewQueued, Score: score, CreatedAt: time.Now().UTC()}
	var sinceArg any
	if !since.IsZero() {
		rv.Since, sinceArg = &since, since
	}
	_, err := s.db.ExecContext(ctx, rb(`INSERT INTO learning_reviews (id, workspace_id, task_id, status, score, since, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`), rv.ID, ws, taskID, rv.Status, score, sinceArg, rv.CreatedAt)
	return rv, err
}

func (s *Store) LastReviewAt(ctx context.Context, ws, taskID string) (time.Time, error) {
	var at sql.NullTime
	err := s.db.QueryRowContext(ctx, rb(`SELECT max(created_at) FROM learning_reviews WHERE workspace_id = ? AND task_id = ?`),
		ws, taskID).Scan(&at)
	return at.Time, err
}

func (s *Store) ClaimNext(ctx context.Context) (*Review, error) {
	row := s.db.QueryRowContext(ctx, rb(`UPDATE learning_reviews SET status = ?
		WHERE id = (SELECT id FROM learning_reviews WHERE status = ? ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
		RETURNING `+reviewCols), ReviewRunning, ReviewQueued)
	rv, err := scanReview(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &rv, nil
}

func (s *Store) FinishReview(ctx context.Context, rv *Review) error {
	now := time.Now().UTC()
	rv.FinishedAt = &now
	_, err := s.db.ExecContext(ctx, rb(`UPDATE learning_reviews SET status = ?, model = ?, provider = ?, input_tokens = ?,
		output_tokens = ?, cost_usd = ?, lessons = ?, error = ?, finished_at = ? WHERE id = ?`),
		rv.Status, rv.Model, rv.Provider, rv.InputTokens, rv.OutputTokens, rv.CostUSD, rv.Lessons, rv.Error, now, rv.ID)
	return err
}

func (s *Store) RequeueWaiting(ctx context.Context, before time.Time) (int64, error) {
	res, err := s.db.ExecContext(ctx, rb(`UPDATE learning_reviews SET status = ? WHERE status = ? AND created_at < ?`),
		ReviewQueued, ReviewWaitingBudget, before)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

func (s *Store) RequeueStale(ctx context.Context) error {
	_, err := s.db.ExecContext(ctx, rb(`UPDATE learning_reviews SET status = ? WHERE status = ?`), ReviewQueued, ReviewRunning)
	return err
}

func (s *Store) MonthCost(ctx context.Context, ws string, now time.Time) (float64, error) {
	start := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	var cost float64
	err := s.db.QueryRowContext(ctx, rb(`SELECT COALESCE(sum(cost_usd), 0) FROM learning_reviews
		WHERE workspace_id = ? AND created_at >= ?`), ws, start).Scan(&cost)
	return cost, err
}

func (s *Store) Reviews(ctx context.Context, ws, taskID string, limit int) ([]Review, error) {
	q := `SELECT ` + reviewCols + ` FROM learning_reviews WHERE workspace_id = ?`
	args := []any{ws}
	if taskID != "" {
		q += ` AND task_id = ?`
		args = append(args, taskID)
	}
	q += ` ORDER BY created_at DESC LIMIT ?`
	args = append(args, limit)
	rows, err := s.db.QueryContext(ctx, rb(q), args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []Review
	for rows.Next() {
		rv, err := scanReview(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, rv)
	}
	return out, rows.Err()
}

const proposalCols = `id, workspace_id, review_id, task_ids, target_type, target, name, operation, title, description,
	old_text, new_text, rationale, signals, confidence, warnings, status, reason, seen_in, text_hash, created_at,
	updated_at, decided_at, decided_by, applied_revision, expires_at`

func scanProposal(r interface{ Scan(...any) error }) (Proposal, error) {
	var (
		p                     Proposal
		tasks, signals, warns string
		typ                   string
		decided               sql.NullTime
	)
	err := r.Scan(&p.ID, &p.WorkspaceID, &p.ReviewID, &tasks, &typ, &p.Target, &p.Name, &p.Operation, &p.Title,
		&p.Description, &p.OldText, &p.NewText, &p.Rationale, &signals, &p.Confidence, &warns, &p.Status, &p.Reason,
		&p.SeenIn, &p.TextHash, &p.CreatedAt, &p.UpdatedAt, &decided, &p.DecidedBy, &p.Applied, &p.ExpiresAt)
	if err != nil {
		return p, err
	}
	p.TargetType = TargetType(typ)
	for _, f := range []struct {
		raw string
		to  any
	}{{tasks, &p.TaskIDs}, {signals, &p.Signals}, {warns, &p.Warnings}} {
		if err := json.Unmarshal([]byte(f.raw), f.to); err != nil {
			return p, err
		}
	}
	if p.TaskIDs == nil {
		p.TaskIDs = []string{}
	}
	if p.Warnings == nil {
		p.Warnings = []string{}
	}
	if p.Signals == nil {
		p.Signals = []Signal{}
	}
	if decided.Valid {
		p.DecidedAt = &decided.Time
	}
	return p, nil
}

func (s *Store) AddProposal(ctx context.Context, p Proposal) (Proposal, bool, error) {
	now := time.Now().UTC()
	p.TextHash = HashText(p.TargetType, p.Target, p.Name, p.NewText)
	pending, err := s.Proposals(ctx, ProposalFilter{
		WorkspaceID: p.WorkspaceID, Status: StatusPending, TargetType: p.TargetType, Target: p.Target, Limit: 200,
	})
	if err != nil {
		return p, false, err
	}
	for i := range pending {
		old := &pending[i]
		if old.Name != p.Name || (old.TextHash != p.TextHash && !Alike(old.NewText, p.NewText)) {
			continue
		}
		old.SeenIn++
		old.TaskIDs = appendNew(old.TaskIDs, p.TaskIDs...)
		old.Signals = append(old.Signals, p.Signals...)
		old.Warnings = appendNew(old.Warnings, p.Warnings...)
		if p.Confidence == ConfidenceHigh || old.SeenIn >= 2 {
			old.Confidence = ConfidenceHigh
		}
		_, err = s.db.ExecContext(ctx, rb(`UPDATE learning_proposals SET seen_in = ?, task_ids = ?, signals = ?,
			warnings = ?, confidence = ?, updated_at = ?, expires_at = ? WHERE id = ?`),
			old.SeenIn, asJSON(old.TaskIDs), asJSON(old.Signals), asJSON(old.Warnings), old.Confidence, now,
			now.Add(ProposalTTL), old.ID)
		return *old, true, err
	}
	p.ID, p.Status, p.SeenIn, p.CreatedAt, p.UpdatedAt, p.ExpiresAt = newID("lp_"), StatusPending, 1, now, now, now.Add(ProposalTTL)
	if p.Warnings == nil {
		p.Warnings = []string{}
	}
	if p.TaskIDs == nil {
		p.TaskIDs = []string{}
	}
	if p.Signals == nil {
		p.Signals = []Signal{}
	}
	_, err = s.db.ExecContext(ctx, rb(`INSERT INTO learning_proposals (`+proposalCols+`)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
		p.ID, p.WorkspaceID, p.ReviewID, asJSON(p.TaskIDs), string(p.TargetType), p.Target, p.Name, p.Operation,
		p.Title, p.Description, p.OldText, p.NewText, p.Rationale, asJSON(p.Signals), p.Confidence, asJSON(p.Warnings),
		p.Status, "", p.SeenIn, p.TextHash, p.CreatedAt, p.UpdatedAt, nil, "", 0, p.ExpiresAt)
	return p, false, err
}

func appendNew(list []string, more ...string) []string {
	for _, m := range more {
		if m != "" && !contains(list, m) {
			list = append(list, m)
		}
	}
	return list
}

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

type ProposalFilter struct {
	WorkspaceID string
	Status      string
	TargetType  TargetType
	Target      string
	Limit       int
}

func (s *Store) Proposals(ctx context.Context, f ProposalFilter) ([]Proposal, error) {
	q := `SELECT ` + proposalCols + ` FROM learning_proposals WHERE workspace_id = ?`
	args := []any{f.WorkspaceID}
	if f.Status != "" {
		q += ` AND status = ?`
		args = append(args, f.Status)
	}
	if f.TargetType != "" {
		q += ` AND target_type = ?`
		args = append(args, string(f.TargetType))
	}
	if f.Target != "" {
		q += ` AND target = ?`
		args = append(args, f.Target)
	}
	if f.Limit <= 0 || f.Limit > 500 {
		f.Limit = 100
	}
	q += ` ORDER BY created_at DESC LIMIT ?`
	args = append(args, f.Limit)
	rows, err := s.db.QueryContext(ctx, rb(q), args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []Proposal{}
	for rows.Next() {
		p, err := scanProposal(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Store) Proposal(ctx context.Context, ws, id string) (Proposal, error) {
	p, err := scanProposal(s.db.QueryRowContext(ctx, rb(`SELECT `+proposalCols+` FROM learning_proposals
		WHERE workspace_id = ? AND id = ?`), ws, id))
	if errors.Is(err, sql.ErrNoRows) {
		return p, ErrNotFound
	}
	return p, err
}

func (s *Store) CountPending(ctx context.Context, ws string) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx, rb(`SELECT count(*) FROM learning_proposals WHERE workspace_id = ? AND status = ?`),
		ws, StatusPending).Scan(&n)
	return n, err
}

func (s *Store) Decide(ctx context.Context, ws, id, status, reason, by, newText string, applied int64) (Proposal, error) {
	now := time.Now().UTC()
	q := `UPDATE learning_proposals SET status = ?, reason = ?, decided_by = ?, decided_at = ?, applied_revision = ?, updated_at = ?`
	args := []any{status, reason, by, now, applied, now}
	if newText != "" {
		q += `, new_text = ?`
		args = append(args, newText)
	}
	q += ` WHERE workspace_id = ? AND id = ? AND status = ?`
	args = append(args, ws, id, StatusPending)
	res, err := s.db.ExecContext(ctx, rb(q), args...)
	if err != nil {
		return Proposal{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		if _, err := s.Proposal(ctx, ws, id); err != nil {
			return Proposal{}, err
		}
		return Proposal{}, ErrNotPending
	}
	return s.Proposal(ctx, ws, id)
}

func (s *Store) Expire(ctx context.Context, now time.Time) (int64, error) {
	res, err := s.db.ExecContext(ctx, rb(`UPDATE learning_proposals SET status = ?, updated_at = ? WHERE status = ? AND expires_at < ?`),
		StatusExpired, now, StatusPending, now)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

type Rejection struct {
	TargetType TargetType `json:"target_type"`
	Title      string     `json:"title"`
	Text       string     `json:"text"`
	Reason     string     `json:"reason"`
	Hash       string     `json:"-"`
}

func (s *Store) Rejections(ctx context.Context, ws string, limit int) ([]Rejection, error) {
	rows, err := s.db.QueryContext(ctx, rb(`SELECT target_type, title, new_text, reason, text_hash FROM learning_proposals
		WHERE workspace_id = ? AND status = ? ORDER BY decided_at DESC LIMIT ?`), ws, StatusRejected, limit)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []Rejection
	for rows.Next() {
		var (
			r   Rejection
			typ string
		)
		if err := rows.Scan(&typ, &r.Title, &r.Text, &r.Reason, &r.Hash); err != nil {
			return nil, err
		}
		r.TargetType = TargetType(typ)
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Store) WasRejected(ctx context.Context, ws, hash string) (bool, error) {
	var n int
	err := s.db.QueryRowContext(ctx, rb(`SELECT count(*) FROM learning_proposals WHERE workspace_id = ? AND status = ? AND text_hash = ?`),
		ws, StatusRejected, hash).Scan(&n)
	return n > 0, err
}

type Rate struct {
	Key      string  `json:"key"`
	Approved int     `json:"approved"`
	Rejected int     `json:"rejected"`
	Expired  int     `json:"expired"`
	Pending  int     `json:"pending"`
	Rate     float64 `json:"acceptance"`
}

type Stats struct {
	ByTarget        []Rate    `json:"by_target"`
	BySignal        []Rate    `json:"by_signal"`
	Decided         int       `json:"decided"`
	Acceptance      float64   `json:"acceptance"`
	TeamConventions int       `json:"team_conventions"`
	MonthCostUSD    float64   `json:"month_cost_usd"`
	Months          []Monthly `json:"months"`
	Reviews         int       `json:"reviews"`
}

type Monthly struct {
	Month   string  `json:"month"`
	CostUSD float64 `json:"cost_usd"`
	Reviews int     `json:"reviews"`
}

func (s *Store) Stats(ctx context.Context, ws string, now time.Time) (Stats, error) {
	all, err := s.Proposals(ctx, ProposalFilter{WorkspaceID: ws, Limit: 500})
	if err != nil {
		return Stats{}, err
	}
	byTarget, bySignal := map[string]*Rate{}, map[string]*Rate{}
	var st Stats
	approved := 0
	for i := range all {
		p := &all[i]
		if p.TargetType == TargetTeamConvention {
			st.TeamConventions++
		}
		bump(byTarget, string(p.TargetType), p.Status)
		seen := map[SignalType]bool{}
		for j := range p.Signals {
			if t := p.Signals[j].Type; !seen[t] {
				seen[t] = true
				bump(bySignal, string(t), p.Status)
			}
		}
		switch p.Status {
		case StatusApproved:
			approved++
			st.Decided++
		case StatusRejected:
			st.Decided++
		}
	}
	if st.Decided > 0 {
		st.Acceptance = float64(approved) / float64(st.Decided)
	}
	st.ByTarget, st.BySignal = rates(byTarget), rates(bySignal)
	if st.MonthCostUSD, err = s.MonthCost(ctx, ws, now); err != nil {
		return st, err
	}
	rows, err := s.db.QueryContext(ctx, rb(`SELECT to_char(date_trunc('month', created_at AT TIME ZONE 'UTC'), 'YYYY-MM'),
		COALESCE(sum(cost_usd), 0), count(*) FROM learning_reviews WHERE workspace_id = ?
		GROUP BY 1 ORDER BY 1 DESC LIMIT 12`), ws)
	if err != nil {
		return st, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var m Monthly
		if err := rows.Scan(&m.Month, &m.CostUSD, &m.Reviews); err != nil {
			return st, err
		}
		st.Reviews += m.Reviews
		st.Months = append(st.Months, m)
	}
	return st, rows.Err()
}

func bump(m map[string]*Rate, key, status string) {
	r := m[key]
	if r == nil {
		r = &Rate{Key: key}
		m[key] = r
	}
	switch status {
	case StatusApproved:
		r.Approved++
	case StatusRejected:
		r.Rejected++
	case StatusExpired:
		r.Expired++
	case StatusPending:
		r.Pending++
	}
}

func rates(m map[string]*Rate) []Rate {
	out := make([]Rate, 0, len(m))
	for _, r := range m {
		if d := r.Approved + r.Rejected; d > 0 {
			r.Rate = float64(r.Approved) / float64(d)
		}
		out = append(out, *r)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Key < out[j].Key })
	return out
}
