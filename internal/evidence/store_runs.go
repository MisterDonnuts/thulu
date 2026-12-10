package evidence

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/project"
)

//i18n:ignore SQL column list
const batchCols = `b.id, b.workspace_id, b.environment_id, b.trigger, b.trigger_ref, b.status, b.total, b.passed,
	b.failed, b.blocked, b.errored, b.canceled, b.runner, b.error, b.created_by, b.created_at, b.started_at, b.finished_at,
	b.base_url, b.source_branch, b.source_commit, b.sandbox_status, b.sandbox_phase, b.sandbox_error,
	b.sandbox_reason, b.sandbox_reason_args, b.locale, b.safe_only, b.task_id, b.collection_id, COALESCE(col.name, ''),
	b.not_run, b.handled_at, COALESCE(NULLIF(bpe.display_name, ''), bpe.name, be.name, ''), COALESCE(be.kind, ''),
	COALESCE(be.project_id, ''),
	CASE be.kind WHEN 'project' THEN COALESCE(bpe.is_production, FALSE) WHEN 'sandbox' THEN FALSE
		ELSE COALESCE(be.is_production, FALSE) END`

// Joins what a batch row shows: its collection's name and its environment's label.
//
//i18n:ignore SQL fragment
const batchFrom = ` FROM evidence_batches b
	LEFT JOIN evidence_collections col ON col.id = b.collection_id
	LEFT JOIN evidence_environments be ON be.id = b.environment_id
	LEFT JOIN project_environments bpe ON be.kind = 'project' AND bpe.id = be.project_environment_id`

func scanBatch(r rowScanner, extra ...any) (Batch, error) {
	var b Batch
	var started, finished, handled sql.NullTime
	var reasonArgs string
	dest := append([]any{&b.ID, &b.WorkspaceID, &b.EnvironmentID, &b.Trigger, &b.TriggerRef, &b.Status, &b.Total,
		&b.Passed, &b.Failed, &b.Blocked, &b.Errored, &b.Canceled, &b.Runner, &b.Error, &b.CreatedBy,
		&b.CreatedAt, &started, &finished, &b.BaseURL, &b.SourceBranch, &b.SourceCommit, &b.SandboxStatus,
		&b.SandboxPhase, &b.SandboxError, &b.SandboxReason, &reasonArgs, &b.Locale, &b.SafeOnly, &b.TaskID,
		&b.CollectionID, &b.CollectionName, &b.NotRun, &handled, &b.EnvironmentLabel, &b.EnvironmentKind,
		&b.EnvironmentProjectID, &b.EnvironmentIsProduction}, extra...)
	err := r.Scan(dest...)
	b.CreatedAt = b.CreatedAt.UTC()
	b.StartedAt, b.FinishedAt, b.HandledAt = timePtr(started), timePtr(finished), timePtr(handled)
	if reasonArgs != "" && json.Unmarshal([]byte(reasonArgs), &b.reasonArgs) != nil {
		b.reasonArgs = nil
	}
	b.Kind = BatchKind(b)
	if b.FinishedAt != nil {
		from := b.CreatedAt
		if b.StartedAt != nil {
			from = *b.StartedAt
		}
		ms := b.FinishedAt.Sub(from).Milliseconds()
		if ms < 0 {
			ms = 0
		}
		b.DurationMS = &ms
	}
	return b, err
}

// productionFlags applies the Production rule (release_environment included) to the batches' flag.
func (s *Store) productionFlags(ctx context.Context, ws string, bs []Batch) {
	if s.Production == nil {
		return
	}
	seen := map[string]bool{}
	for i := range bs {
		id := bs[i].EnvironmentID
		v, ok := seen[id]
		if !ok {
			if e, err := s.GetEnvironment(ctx, ws, id); err == nil {
				v = s.isProduction(ctx, e)
			} else {
				v = bs[i].EnvironmentIsProduction
			}
			seen[id] = v
		}
		bs[i].EnvironmentIsProduction = v
	}
}

func (b *Batch) runLocale() string {
	if b.Locale != "" {
		return b.Locale
	}
	return i18n.DaemonLocale()
}

func (b *Batch) localize(ctx context.Context) {
	loc := i18n.FromContext(ctx)
	b.ErrorCause = RunnerCause(b.Error)
	if b.ErrorCause != "" {
		b.Error = LocalizeRunnerError(b.Error, loc)
	}
	if b.SandboxReason == "" {
		return
	}
	reason := Reason{Code: b.SandboxReason, Args: b.reasonArgs}
	stored, why := reason.String(), reason.Text(loc)
	if b.SandboxError != "" {
		b.SandboxError = why
	}
	if b.Status == BatchError {
		b.Error = i18n.T(loc, "evidence.reasons.sandbox_failed", "reason", why)
	}
	for i := range b.Runs {
		if b.Runs[i].Status == RunCanceled && b.Runs[i].Error == stored {
			b.Runs[i].Error = why
		}
	}
}

type BatchSpec struct {
	EnvironmentID     string   `json:"environment_id"`
	CaseIDs           []string `json:"case_ids,omitempty"`
	ProjectID         string   `json:"project_id,omitempty"`
	IncludeUnassigned bool     `json:"include_unassigned,omitempty"`
	Tag               string   `json:"tag,omitempty"`
	Branch            string   `json:"branch,omitempty"`
	Trigger           string   `json:"-"`
	TriggerRef        string   `json:"-"`
	Locale            string   `json:"-"`
	// Only the cases a person marked safe for production.
	SafeOnly bool `json:"safe_only,omitempty"`
	// The task the batch was queued for; set by the caller, never by the request body.
	TaskID string `json:"-"`
	// The collection the batch runs; caller-set only.
	CollectionID string `json:"-"`
	// Runs each case this many times (main verification of candidates).
	Repeat int `json:"-"`
	// Case states a filter-based batch picks; empty means library only. Explicit CaseIDs also take
	// drafts and candidates.
	IncludeStates []string `json:"-"`
}

// Must agree with CaseRunsOn. Columns are unqualified (evidence_cases).
func eligibleCases(env *Environment) (string, []any) {
	switch env.Kind {
	case KindProject:
		return "project_id IN ('', ?)", []any{env.ProjectID}
	case KindSandbox:
		return "project_id = ?", []any{env.ProjectID}
	}
	return "", nil
}

// Each run copies the take, so re-recording a case does not change a replay already queued.
func (s *Store) CreateBatch(ctx context.Context, ws, author string, spec BatchSpec) (*Batch, error) {
	env, err := s.GetEnvironment(ctx, ws, spec.EnvironmentID)
	if err != nil {
		return nil, err
	}
	b := Batch{ID: newID(), WorkspaceID: ws, EnvironmentID: env.ID, Trigger: spec.Trigger, TriggerRef: spec.TriggerRef,
		Status: BatchQueued, CreatedBy: author, CreatedAt: time.Now().UTC(), BaseURL: env.BaseURL, Locale: spec.Locale,
		SafeOnly: spec.SafeOnly, TaskID: spec.TaskID, CollectionID: spec.CollectionID}
	if b.Trigger == "" {
		b.Trigger = TriggerManual
	}
	switch {
	case env.Kind == KindSandbox:
		if b.SourceBranch, err = sandboxBranch(spec.Branch, env.DefaultBranch); err != nil {
			return nil, err
		}
		b.SandboxStatus = SandboxPending
	case strings.TrimSpace(spec.Branch) != "":
		return nil, apperr.Invalid("evidence.errors.branch_sandbox_only")
	case env.BaseURL == "":
		return nil, apperr.Precondition("evidence.errors.env_no_url", "env", env.Label())
	}
	where, args, err := s.batchCaseFilter(ctx, ws, env, spec)
	if err != nil {
		return nil, err
	}
	var unsafe []string
	if spec.SafeOnly {
		if unsafe, err = s.unsafeKeys(ctx, where, args); err != nil {
			return nil, err
		}
		where = append(where, "safe_for_prod")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.begin")
	}
	defer func() { _ = tx.Rollback() }()
	if _, err = tx.ExecContext(ctx, s.rb(`INSERT INTO evidence_batches (id, workspace_id, environment_id, trigger,
		trigger_ref, status, created_by, created_at, base_url, source_branch, sandbox_status, locale, safe_only, task_id,
		collection_id)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
		b.ID, b.WorkspaceID, b.EnvironmentID, b.Trigger, b.TriggerRef, b.Status, b.CreatedBy, b.CreatedAt, b.BaseURL, b.SourceBranch,
		b.SandboxStatus, b.Locale, b.SafeOnly, b.TaskID, b.CollectionID); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.insert_batch")
	}
	repeat := spec.Repeat
	if repeat < 1 {
		repeat = 1
	}
	res, err := tx.ExecContext(ctx, s.rb(`INSERT INTO evidence_runs (id, workspace_id, batch_id, case_id,
		environment_id, position, status, take, created_at)
		SELECT substr(md5(random()::text || id || g.n::text), 1, 16), workspace_id, ?, id, ?,
			ROW_NUMBER() OVER (ORDER BY CAST(SUBSTRING(key FROM '[0-9]+$') AS INTEGER) NULLS LAST, created_at, g.n),
			'queued', take, ?
		FROM evidence_cases CROSS JOIN generate_series(1, ?) AS g(n) WHERE `+strings.Join(where, " AND ")),
		append([]any{b.ID, env.ID, b.CreatedAt, repeat}, args...)...)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.insert_batch")
	}
	n, _ := res.RowsAffected()
	if n == 0 && len(unsafe) > 0 {
		return nil, apperr.Precondition("evidence.errors.only_unsafe", "count", len(unsafe), "keys", strings.Join(unsafe, ", "))
	}
	if n == 0 {
		return nil, apperr.Precondition("evidence.errors.nothing_to_run")
	}
	b.Total = int(n)
	if _, err = tx.ExecContext(ctx, s.rb(`UPDATE evidence_batches SET total = ? WHERE id = ?`), b.Total, b.ID); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.insert_batch")
	}
	if err = tx.Commit(); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.commit")
	}
	out, err := s.GetBatch(ctx, ws, b.ID)
	if err == nil {
		out.SkippedUnsafe = unsafe
	}
	return out, err
}

// batchCaseFilter is the WHERE over evidence_cases that picks a batch's cases, before safe_only.
func (s *Store) batchCaseFilter(ctx context.Context, ws string, env *Environment, spec BatchSpec) ([]string, []any, error) {
	//i18n:ignore SQL fragment
	where := []string{"workspace_id = ?", "take IS NOT NULL"}
	args := []any{ws}
	states := spec.IncludeStates
	if len(spec.CaseIDs) > 0 {
		cond, ids := caseRefs(spec.CaseIDs)
		if err := s.checkEligible(ctx, ws, env, cond, ids); err != nil {
			return nil, nil, err
		}
		where = append(where, cond)
		args = append(args, ids...)
		if len(states) == 0 {
			states = []string{StateLibrary, StateDraft, StateCandidate}
		}
	}
	if len(states) == 0 {
		states = []string{StateLibrary}
	}
	//i18n:ignore SQL fragment
	where = append(where, "state IN ("+placeholders(len(states))+")")
	for _, st := range states {
		args = append(args, st)
	}
	if spec.CollectionID != "" {
		c, err := s.collectionRow(ctx, ws, spec.CollectionID)
		if err != nil {
			return nil, nil, err
		}
		if c.Mode == ModePick {
			where = append(where, "id IN (SELECT case_id FROM evidence_collection_cases WHERE collection_id = ?)")
			args = append(args, c.ID)
		} else if c.ProjectID != "" {
			// A migrated collection without a project runs every case the environment takes, as its
			// schedule did.
			where = append(where, "project_id = ?")
			args = append(args, c.ProjectID)
		}
	}
	if cond, cargs := projectCond("project_id", spec.ProjectID, spec.IncludeUnassigned); cond != "" {
		where = append(where, cond)
		args = append(args, cargs...)
	}
	if cond, cargs := eligibleCases(env); cond != "" {
		where = append(where, cond)
		args = append(args, cargs...)
	}
	if spec.Tag != "" {
		where = append(where, "tags @> CAST(? AS jsonb)")
		args = append(args, jsonText([]string{spec.Tag}))
	}
	return where, args, nil
}

// unsafeKeys lists the cases the other filters pick that nobody marked safe for production, so a
// safe_only batch can say what it did not run.
func (s *Store) unsafeKeys(ctx context.Context, where []string, args []any) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT key FROM evidence_cases WHERE `+strings.Join(where, " AND ")+
		` AND NOT safe_for_prod ORDER BY CAST(SUBSTRING(key FROM '[0-9]+$') AS INTEGER) NULLS LAST, created_at`), args...)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.insert_batch")
	}
	defer rows.Close()
	var keys []string
	for rows.Next() {
		var k string
		if err = rows.Scan(&k); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.insert_batch")
		}
		keys = append(keys, k)
	}
	return keys, rows.Err()
}

func caseRefs(refs []string) (string, []any) {
	ph := placeholders(len(refs))
	args := make([]any, 0, 2*len(refs))
	for _, id := range refs {
		args = append(args, id)
	}
	for _, id := range refs {
		args = append(args, id)
	}
	//i18n:ignore SQL fragment
	return "(id IN (" + ph + ") OR key IN (" + ph + "))", args
}

func (s *Store) checkEligible(ctx context.Context, ws string, env *Environment, refCond string, refArgs []any) error {
	cond, cargs := eligibleCases(env)
	if cond == "" {
		return nil
	}
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT key FROM evidence_cases WHERE workspace_id = ? AND `+refCond+
		` AND NOT (`+cond+`) ORDER BY key`), append(append([]any{ws}, refArgs...), cargs...)...)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.insert_batch")
	}
	defer rows.Close()
	var keys []string
	for rows.Next() {
		var k string
		if err = rows.Scan(&k); err != nil {
			return apperr.Wrap(err, "evidence.errors.insert_batch")
		}
		keys = append(keys, k)
	}
	if err = rows.Err(); err != nil {
		return apperr.Wrap(err, "evidence.errors.insert_batch")
	}
	if len(keys) > 0 {
		return apperr.Conflict("evidence.errors.case_not_on_env", "keys", strings.Join(keys, ", "), "env", env.Label())
	}
	return nil
}

func sandboxBranch(asked, defaultBranch string) (string, error) {
	branch := strings.TrimSpace(asked)
	if branch == "" {
		branch = defaultBranch
	}
	if branch == "" {
		branch = "main"
	}
	if err := project.ValidateBranchName(branch); err != nil {
		return "", apperr.Invalid("evidence.errors.branch_invalid", "branch", branch)
	}
	return branch, nil
}

func (s *Store) GetBatch(ctx context.Context, ws, id string) (*Batch, error) {
	var log string
	b, err := scanBatch(s.db.QueryRowContext(ctx, s.rb(`SELECT `+batchCols+`, b.sandbox_log`+batchFrom+`
		WHERE b.workspace_id = ? AND b.id = ?`), ws, id), &log)
	if err != nil {
		return nil, notFound(err, "evidence.errors.batch_not_found", "id", id)
	}
	b.SandboxLog = log
	if b.Runs, err = s.ListRuns(ctx, RunFilter{WorkspaceID: ws, BatchID: id, Limit: MaxListLimit}); err != nil {
		return nil, err
	}
	b.localize(ctx)
	one := []Batch{b}
	s.productionFlags(ctx, ws, one)
	b = one[0]
	b.TaskKey, b.BoardID = s.newTaskRefs().get(ctx, b.TaskID)
	return &b, nil
}

func (s *Store) BatchHeader(ctx context.Context, ws, id string) (*Batch, error) {
	b, err := scanBatch(s.db.QueryRowContext(ctx, s.rb(`SELECT `+batchCols+batchFrom+`
		WHERE b.workspace_id = ? AND b.id = ?`), ws, id))
	if err != nil {
		return nil, notFound(err, "evidence.errors.batch_not_found", "id", id)
	}
	return &b, nil
}

func (s *Store) batchByID(ctx context.Context, id string) (*Batch, error) {
	b, err := scanBatch(s.db.QueryRowContext(ctx, s.rb(`SELECT `+batchCols+batchFrom+` WHERE b.id = ?`), id))
	if err != nil {
		return nil, notFound(err, "evidence.errors.batch_not_found", "id", id)
	}
	return &b, nil
}

func (s *Store) ListBatches(ctx context.Context, ws, envID, projectID string, limit int) ([]Batch, error) {
	return s.FindBatches(ctx, ws, BatchFilter{EnvironmentID: envID, ProjectID: projectID, Limit: limit})
}

// BatchFilter narrows FindBatches; empty fields do not filter.
type BatchFilter struct {
	EnvironmentID string
	ProjectID     string
	Trigger       string
	// A substring of trigger_ref: a deploy's is "owner/repo@sha7 · environment", an agent's the task.
	Ref          string
	TaskID       string
	CollectionID string
	// all | staging | production | branches (Corridas chips).
	Where string
	Limit int
}

// Corridas chips.
const (
	WhereAll        = "all"
	WhereStaging    = "staging"
	WhereProduction = "production"
	WhereBranches   = "branches"
)

func (s *Store) batchWhere(ws string, f BatchFilter) (string, []any) {
	q := ` WHERE b.workspace_id = ?`
	args := []any{ws}
	for _, c := range []struct{ col, val string }{
		{"b.environment_id", f.EnvironmentID}, {"b.trigger", f.Trigger}, {"b.task_id", f.TaskID},
		{"b.collection_id", f.CollectionID},
	} {
		if c.val != "" {
			q += ` AND ` + c.col + ` = ?`
			args = append(args, c.val)
		}
	}
	if f.Ref != "" {
		q += ` AND b.trigger_ref LIKE ? ESCAPE '\'`
		args = append(args, "%"+likeEscape(f.Ref)+"%")
	}
	if cond, cargs := projectCond("e.project_id", f.ProjectID, false); cond != "" {
		//i18n:ignore SQL fragment
		q += ` AND b.environment_id IN (SELECT e.id FROM evidence_environments e WHERE ` + cond + `)`
		args = append(args, cargs...)
	}
	return q, args
}

// FindBatches lists a workspace's batches, newest first. Where needs the production rule, so it is
// applied after the query, over at most MaxListLimit rows.
func (s *Store) FindBatches(ctx context.Context, ws string, f BatchFilter) ([]Batch, error) {
	where, args := s.batchWhere(ws, f)
	limit := clampLimit(f.Limit)
	fetch := limit
	if f.Where != "" && f.Where != WhereAll {
		fetch = MaxListLimit
	}
	out, err := s.queryBatches(ctx, ws, where, args, fetch)
	if err != nil {
		return nil, err
	}
	if f.Where != "" && f.Where != WhereAll {
		kept := out[:0]
		for i := range out {
			if batchWhereOf(out[i]) == f.Where {
				kept = append(kept, out[i])
			}
		}
		out = kept
	}
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

func batchWhereOf(b Batch) string {
	switch {
	case b.EnvironmentKind == KindSandbox:
		return WhereBranches
	case b.EnvironmentIsProduction:
		return WhereProduction
	}
	return WhereStaging
}

// BatchCounts counts the Corridas chips over the filter, Where ignored: one count per environment,
// classified in Go because production is the API's rule.
func (s *Store) BatchCounts(ctx context.Context, ws string, f BatchFilter) (map[string]int, error) {
	f.Where = ""
	where, args := s.batchWhere(ws, f)
	out := map[string]int{WhereAll: 0, WhereStaging: 0, WhereProduction: 0, WhereBranches: 0}
	counts, err := s.countBy(ctx, `SELECT b.environment_id, COUNT(*) FROM evidence_batches b`+where+
		` GROUP BY b.environment_id`, args...)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_batches")
	}
	for env, n := range counts {
		b := Batch{}
		if e, eerr := s.envByID(ctx, env); eerr == nil {
			b.EnvironmentKind, b.EnvironmentIsProduction = e.Kind, s.isProduction(ctx, e)
		}
		out[WhereAll] += n
		out[batchWhereOf(b)] += n
	}
	return out, nil
}

func (s *Store) queryBatches(ctx context.Context, ws, where string, args []any, limit int) ([]Batch, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT `+batchCols+batchFrom+where+` ORDER BY b.created_at DESC LIMIT ?`),
		append(args, limit)...)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_batches")
	}
	defer rows.Close()
	out := []Batch{}
	for rows.Next() {
		b, scanErr := scanBatch(rows)
		if scanErr != nil {
			return nil, apperr.Wrap(scanErr, "evidence.errors.list_batches")
		}
		b.localize(ctx)
		out = append(out, b)
	}
	if err = rows.Err(); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_batches")
	}
	s.productionFlags(ctx, ws, out)
	refs := s.newTaskRefs()
	for i := range out {
		out[i].TaskKey, out[i].BoardID = refs.get(ctx, out[i].TaskID)
	}
	return out, nil
}

func clampLimit(n int) int {
	if n <= 0 {
		return DefaultListLimit
	}
	if n > MaxListLimit {
		return MaxListLimit
	}
	return n
}

func (s *Store) QueuedBatches(ctx context.Context) ([]Batch, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+batchCols+batchFrom+`
		WHERE b.status = 'queued' ORDER BY b.created_at`)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_batches")
	}
	defer rows.Close()
	var out []Batch
	for rows.Next() {
		b, scanErr := scanBatch(rows)
		if scanErr != nil {
			return nil, apperr.Wrap(scanErr, "evidence.errors.list_batches")
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

func (s *Store) RunningBatches(ctx context.Context) ([]Batch, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+batchCols+batchFrom+` WHERE b.status = 'running'`)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_batches")
	}
	defer rows.Close()
	var out []Batch
	for rows.Next() {
		b, scanErr := scanBatch(rows)
		if scanErr != nil {
			return nil, apperr.Wrap(scanErr, "evidence.errors.list_batches")
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

// UnhandledBatches: closed batches the post-close hook has not seen.
func (s *Store) UnhandledBatches(ctx context.Context) ([]Batch, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+batchCols+batchFrom+`
		WHERE b.handled_at IS NULL AND b.finished_at IS NOT NULL ORDER BY b.finished_at LIMIT 200`)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_batches")
	}
	defer rows.Close()
	var out []Batch
	for rows.Next() {
		b, scanErr := scanBatch(rows)
		if scanErr != nil {
			return nil, apperr.Wrap(scanErr, "evidence.errors.list_batches")
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

func (s *Store) MarkBatchHandled(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_batches SET handled_at = ? WHERE id = ?`), time.Now().UTC(), id)
	return err
}

func (s *Store) StartBatch(ctx context.Context, id, runner string) (bool, error) {
	res, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_batches SET status = 'running', runner = ?,
		started_at = ? WHERE id = ? AND status = 'queued'`), runner, time.Now().UTC(), id)
	if err != nil {
		return false, apperr.Wrap(err, "evidence.errors.update_batch")
	}
	n, _ := res.RowsAffected()
	return n == 1, nil
}

func (s *Store) CloseBatch(ctx context.Context, id, reason string) error {
	now := time.Now().UTC()
	msg := reason
	if msg == "" {
		msg = i18n.T(i18n.SourceLocale, "evidence.reasons.runner_lost")
	}
	if err := s.closeOpenRuns(ctx, id, msg, now); err != nil {
		return err
	}
	if err := s.recount(ctx, id); err != nil {
		return err
	}
	// FailSandboxBatch may have closed the batch before the runner exits; keep its status and
	// error.
	_, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_batches SET
		status = CASE WHEN status = 'canceled' OR sandbox_status = 'failed' OR finished_at IS NOT NULL THEN status
			WHEN ? <> '' AND passed + failed + blocked = 0 THEN 'error' ELSE 'done' END,
		error = CASE WHEN status = 'canceled' OR sandbox_status = 'failed' OR finished_at IS NOT NULL THEN error ELSE ? END,
		finished_at = COALESCE(finished_at, ?) WHERE id = ?`), reason, reason, now, id)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.update_batch")
	}
	return nil
}

func (s *Store) CancelBatch(ctx context.Context, ws, id string) (*Batch, error) {
	b, err := s.GetBatch(ctx, ws, id)
	if err != nil {
		return nil, err
	}
	if b.Status != BatchQueued && b.Status != BatchRunning {
		return nil, apperr.Conflict("evidence.errors.batch_closed")
	}
	now := time.Now().UTC()
	if _, err = s.db.ExecContext(ctx, s.rb(`UPDATE evidence_runs SET status = 'canceled', finished_at = ?,
		outcome = 'not_run', outcome_cause = 'canceled' WHERE batch_id = ? AND status = 'queued'`), now, id); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.update_batch")
	}
	if recountErr := s.recount(ctx, id); recountErr != nil {
		return nil, recountErr
	}
	// A running batch keeps finished_at empty: its runner finishes the current run, gets 204, and
	// CloseBatch stamps it.
	if _, err = s.db.ExecContext(ctx, s.rb(`UPDATE evidence_batches SET status = 'canceled',
		finished_at = CASE WHEN started_at IS NULL THEN ? ELSE finished_at END WHERE id = ?`), now, id); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.update_batch")
	}
	return s.GetBatch(ctx, ws, id)
}

func (s *Store) finishCanceled(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_batches SET finished_at = COALESCE(finished_at, ?)
		WHERE id = ? AND status = 'canceled'`), time.Now().UTC(), id)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.update_batch")
	}
	return nil
}

func (s *Store) MarkSandboxStarting(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_batches SET sandbox_status = 'starting', sandbox_phase = ''
		WHERE id = ? AND sandbox_status = 'pending'`), id)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.update_batch")
	}
	return nil
}

func (s *Store) MarkSandboxPhase(ctx context.Context, id, phase string) error {
	_, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_batches SET sandbox_phase = ?
		WHERE id = ? AND sandbox_status = 'starting'`), phase, id)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.update_batch")
	}
	return nil
}

func (s *Store) MarkSandboxReady(ctx context.Context, id, baseURL, commit string) (bool, error) {
	res, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_batches SET sandbox_status = 'ready', sandbox_phase = '',
		base_url = ?, source_commit = ? WHERE id = ? AND sandbox_status = 'starting' AND status = 'running'`),
		strings.TrimRight(baseURL, "/"), commit, id)
	if err != nil {
		return false, apperr.Wrap(err, "evidence.errors.update_batch")
	}
	n, _ := res.RowsAffected()
	return n == 1, nil
}

func (s *Store) MarkSandboxReleased(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_batches SET sandbox_status = 'released', sandbox_phase = ''
		WHERE id = ? AND sandbox_status IN ('pending', 'starting', 'ready')`), id)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.update_batch")
	}
	return nil
}

const sandboxLogMax = 3000

func (s *Store) FailSandboxBatch(ctx context.Context, id string, reason Reason, log string) error {
	now := time.Now().UTC()
	why := reason.String()
	if _, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_runs SET status = 'canceled', error = ?, finished_at = ?,
		outcome = 'not_run', outcome_cause = 'sandbox_failed' WHERE batch_id = ? AND status IN ('queued', 'running')`),
		why, now, id); err != nil {
		return apperr.Wrap(err, "evidence.errors.update_batch")
	}
	if err := s.recount(ctx, id); err != nil {
		return err
	}
	args := ""
	if len(reason.Args) > 0 {
		raw, err := json.Marshal(reason.Args)
		if err != nil {
			return apperr.Wrap(err, "evidence.errors.update_batch")
		}
		args = string(raw)
	}
	msg := i18n.T(i18n.SourceLocale, "evidence.reasons.sandbox_failed", "reason", why)
	_, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_batches SET
		status = CASE WHEN status = 'canceled' THEN status ELSE 'error' END,
		error = CASE WHEN status = 'canceled' THEN error ELSE ? END,
		sandbox_status = CASE WHEN sandbox_status = '' THEN '' ELSE 'failed' END, sandbox_phase = '',
		sandbox_error = CASE WHEN sandbox_status = '' THEN '' ELSE ? END,
		sandbox_reason = ?, sandbox_reason_args = ?,
		sandbox_log = CASE WHEN sandbox_status = '' THEN '' ELSE ? END,
		finished_at = COALESCE(finished_at, ?) WHERE id = ?`), msg, why, reason.Code, args,
		logTail(log, sandboxLogMax), now, id)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.update_batch")
	}
	return nil
}

func logTail(log string, maxBytes int) string {
	if len(log) <= maxBytes {
		return log
	}
	tail := log[len(log)-maxBytes:]
	for i := 0; i < len(tail) && i < utf8.UTFMax; i++ {
		if utf8.RuneStart(tail[i]) {
			return tail[i:]
		}
	}
	return tail
}

// failed counts outcome fail only: an app-unavailable fail is not_run.
func (s *Store) recount(ctx context.Context, id string) error {
	return s.recountWith(ctx, s.db, id)
}

type execer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

func (s *Store) recountWith(ctx context.Context, ex execer, id string) error {
	o := RunOutcomeSQL("r")
	_, err := ex.ExecContext(ctx, s.rb(`UPDATE evidence_batches b SET
		passed = c.passed, failed = c.failed, blocked = c.blocked, errored = c.errored, canceled = c.canceled,
		not_run = c.not_run
		FROM (SELECT
			COUNT(*) FILTER (WHERE `+o+` = 'pass') AS passed,
			COUNT(*) FILTER (WHERE `+o+` = 'fail') AS failed,
			COUNT(*) FILTER (WHERE `+o+` = 'blocked') AS blocked,
			COUNT(*) FILTER (WHERE r.status = 'error') AS errored,
			COUNT(*) FILTER (WHERE r.status = 'canceled') AS canceled,
			COUNT(*) FILTER (WHERE `+o+` = 'not_run') AS not_run
			FROM evidence_runs r WHERE r.batch_id = ?) c
		WHERE b.id = ?`), id, id)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.update_batch")
	}
	return nil
}

// closeOpenRuns ends the runs a batch left open as errors (not_run) and records that as their
// last result: the band then says the case could not run there.
func (s *Store) closeOpenRuns(ctx context.Context, batchID, msg string, now time.Time) error {
	cause := RunnerCause(msg)
	if cause == "" {
		cause = CauseRunnerLost
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.begin")
	}
	defer func() { _ = tx.Rollback() }()
	ids, err := s.queryIDs(ctx, tx, `UPDATE evidence_runs SET status = 'error', error = ?, finished_at = ?,
		outcome = 'not_run', outcome_cause = ? WHERE batch_id = ? AND status IN ('queued', 'running') RETURNING id`,
		msg, now, cause, batchID)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.update_batch")
	}
	for _, id := range ids {
		if err := s.resultOfRun(ctx, tx, id); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return apperr.Wrap(err, "evidence.errors.commit")
	}
	return nil
}

//i18n:ignore SQL column list
const runCols = `r.id, r.workspace_id, r.batch_id, r.case_id, COALESCE(c.key, ''), COALESCE(c.title, ''),
	r.environment_id, r.position, r.status, r.checks::text, r.failures::text, r.error, r.duration_ms, r.video_id,
	r.take_id, r.chapters_id, r.poster_id, r.shot_ids::text, COALESCE(b.trigger, ''), COALESCE(b.trigger_ref, ''),
	r.created_at, r.started_at, r.finished_at, r.outcome, r.outcome_cause, r.timeline::text, r.writes::text`

const runFrom = ` FROM evidence_runs r LEFT JOIN evidence_cases c ON c.id = r.case_id
	LEFT JOIN evidence_batches b ON b.id = r.batch_id`

func (r *Run) localize(ctx context.Context) {
	if r.ErrorCause != "" {
		r.Error = LocalizeRunnerError(r.Error, i18n.FromContext(ctx))
	}
}

func scanRun(rs rowScanner, extra ...any) (Run, error) {
	var r Run
	var checks, failures, shots, timeline, writes string
	var started, finished sql.NullTime
	dest := append([]any{&r.ID, &r.WorkspaceID, &r.BatchID, &r.CaseID, &r.CaseKey, &r.CaseTitle, &r.EnvironmentID,
		&r.Position, &r.Status, &checks, &failures, &r.Error, &r.DurationMS, &r.VideoID, &r.TakeID, &r.ChaptersID,
		&r.PosterID, &shots, &r.Trigger, &r.TriggerRef, &r.CreatedAt, &started, &finished, &r.Outcome,
		&r.OutcomeCause, &timeline, &writes}, extra...)
	if err := rs.Scan(dest...); err != nil {
		return r, err
	}
	for _, f := range []struct {
		raw string
		dst any
	}{{checks, &r.Checks}, {failures, &r.Failures}, {shots, &r.ShotIDs}, {timeline, &r.Timeline}, {writes, &r.Writes}} {
		if err := json.Unmarshal([]byte(f.raw), f.dst); err != nil {
			return r, err
		}
	}
	if r.Checks == nil {
		r.Checks = []Check{}
	}
	if r.Failures == nil {
		r.Failures = []Failure{}
	}
	if r.ShotIDs == nil {
		r.ShotIDs = []string{}
	}
	if r.Timeline == nil {
		r.Timeline = []TimelineEntry{}
	}
	if r.Writes == nil {
		r.Writes = []Write{}
	}
	if r.Outcome == "" {
		r.Outcome = legacyOutcome(r.Status)
	}
	r.CreatedAt = r.CreatedAt.UTC()
	r.StartedAt, r.FinishedAt = timePtr(started), timePtr(finished)
	r.ErrorCause = RunnerCause(r.Error)
	return r, nil
}

func (s *Store) ListRuns(ctx context.Context, f RunFilter) ([]Run, error) {
	where := []string{"r.workspace_id = ?"}
	args := []any{f.WorkspaceID}
	order := " ORDER BY r.created_at DESC, r.position DESC"
	if f.BatchID != "" {
		where = append(where, "r.batch_id = ?")
		args = append(args, f.BatchID)
		order = " ORDER BY r.position"
	}
	if f.CaseID != "" {
		where = append(where, "r.case_id = ?")
		args = append(args, f.CaseID)
	}
	if f.EnvironmentID != "" {
		where = append(where, "r.environment_id = ?")
		args = append(args, f.EnvironmentID)
	}
	if len(f.Statuses) > 0 {
		//i18n:ignore SQL fragment
		where = append(where, "r.status IN ("+strings.TrimSuffix(strings.Repeat("?,", len(f.Statuses)), ",")+")")
		for _, st := range f.Statuses {
			args = append(args, st)
		}
	}
	args = append(args, clampLimit(f.Limit))
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT `+runCols+runFrom+` WHERE `+strings.Join(where, " AND ")+order+` LIMIT ?`), args...)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_runs")
	}
	defer rows.Close()
	out := []Run{}
	for rows.Next() {
		r, scanErr := scanRun(rows)
		if scanErr != nil {
			return nil, apperr.Wrap(scanErr, "evidence.errors.list_runs")
		}
		r.localize(ctx)
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Store) GetRun(ctx context.Context, ws, id string) (*Run, error) {
	var take sql.NullString
	var report, metrics, findings string
	//i18n:ignore SQL fragment
	r, err := scanRun(s.db.QueryRowContext(ctx, s.rb(`SELECT `+runCols+`, r.take::text, r.report_md, r.metrics::text,
		r.findings::text`+runFrom+` WHERE r.workspace_id = ? AND r.id = ?`), ws, id), &take, &report, &metrics, &findings)
	if err != nil {
		return nil, notFound(err, "evidence.errors.run_not_found", "id", id)
	}
	r.ReportMD = report
	r.Metrics = json.RawMessage(metrics)
	if err = json.Unmarshal([]byte(findings), &r.Findings); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_runs")
	}
	if r.Findings == nil {
		r.Findings = []Finding{}
	}
	r.localize(ctx)
	if take.Valid {
		r.Take = json.RawMessage(take.String)
	}
	if r.Artifacts, err = s.ListArtifacts(ctx, ws, id); err != nil {
		return nil, err
	}
	return &r, nil
}

func (s *Store) ClaimNextRun(ctx context.Context, ws, batchID string) (*Run, error) {
	b, err := s.batchByID(ctx, batchID)
	if err != nil || b.WorkspaceID != ws {
		return nil, apperr.NotFound("evidence.errors.batch_not_found", "id", batchID)
	}
	if b.Status != BatchRunning {
		return nil, nil
	}
	var id string
	err = s.db.QueryRowContext(ctx, s.rb(`UPDATE evidence_runs SET status = 'running', started_at = ?
		WHERE id = (SELECT id FROM evidence_runs WHERE batch_id = ? AND status = 'queued'
			ORDER BY position LIMIT 1 FOR UPDATE SKIP LOCKED)
		RETURNING id`), time.Now().UTC(), batchID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.claim_run")
	}
	return s.GetRun(ctx, ws, id)
}

func (s *Store) runInBatch(ctx context.Context, ws, batchID, runID string) (status string, err error) {
	err = s.db.QueryRowContext(ctx, s.rb(`SELECT status FROM evidence_runs
		WHERE id = ? AND batch_id = ? AND workspace_id = ?`), runID, batchID, ws).Scan(&status)
	if err != nil {
		return "", notFound(err, "evidence.errors.run_not_found", "id", runID)
	}
	return status, nil
}

func (s *Store) FinishRun(ctx context.Context, ws, batchID, runID string, res RunResult) (*Run, error) {
	status, err := s.runInBatch(ctx, ws, batchID, runID)
	if err != nil {
		return nil, err
	}
	if status != RunRunning {
		return nil, apperr.Conflict("evidence.errors.run_not_running")
	}
	switch res.Status {
	case RunPass, RunFail, RunBlocked, RunError:
	default:
		return nil, apperr.Invalid("evidence.errors.result_status", "status", res.Status)
	}
	if aerr := s.checkRunArtifacts(ctx, runID, &res); aerr != nil {
		return nil, aerr
	}
	if len(res.ReportMD) > maxReportBytes {
		res.ReportMD = res.ReportMD[:maxReportBytes]
	}
	if res.ShotIDs == nil {
		res.ShotIDs = []string{}
	}
	metrics, err := runMetrics(res.Metrics)
	if err != nil {
		return nil, err
	}
	if len(res.Findings) > maxFindings {
		res.Findings = res.Findings[:maxFindings]
	}
	if res.Timeline == nil {
		res.Timeline = []TimelineEntry{}
	}
	if res.Writes == nil {
		res.Writes = []Write{}
	}
	var take sql.NullString
	if err = s.db.QueryRowContext(ctx, s.rb(`SELECT take::text FROM evidence_runs WHERE id = ?`), runID).Scan(&take); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.finish_run")
	}
	judged := Run{Status: res.Status, Checks: res.Checks, Failures: res.Failures, Error: res.Error}
	outcome, cause := RunOutcome(&judged, json.RawMessage(take.String))
	now := time.Now().UTC()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.begin")
	}
	defer func() { _ = tx.Rollback() }()
	_, err = tx.ExecContext(ctx, s.rb(`UPDATE evidence_runs SET status = ?, checks = CAST(? AS jsonb),
		failures = CAST(? AS jsonb), error = ?, duration_ms = ?, report_md = ?, video_id = ?, take_id = ?,
		chapters_id = ?, poster_id = ?, shot_ids = CAST(? AS jsonb), metrics = CAST(? AS jsonb),
		findings = CAST(? AS jsonb), finished_at = ?, outcome = ?, outcome_cause = ?, timeline = CAST(? AS jsonb),
		writes = CAST(? AS jsonb) WHERE id = ?`),
		res.Status, jsonText(res.Checks), jsonText(res.Failures), res.Error, res.DurationMS, res.ReportMD,
		res.VideoID, res.TakeID, res.ChaptersID, res.PosterID, jsonText(res.ShotIDs), metrics, jsonText(res.Findings),
		now, outcome, cause, jsonText(res.Timeline), jsonText(res.Writes), runID)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.finish_run")
	}
	if rerr := s.resultOfRun(ctx, tx, runID); rerr != nil {
		return nil, rerr
	}
	if cerr := s.recountWith(ctx, tx, batchID); cerr != nil {
		return nil, cerr
	}
	if err = tx.Commit(); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.commit")
	}
	return s.GetRun(ctx, ws, runID)
}

// checkRunArtifacts refuses a result naming an artifact that was not uploaded for this run.
func (s *Store) checkRunArtifacts(ctx context.Context, runID string, res *RunResult) error {
	ids := append([]string{res.VideoID, res.TakeID, res.ChaptersID, res.PosterID}, res.ShotIDs...)
	for _, aid := range ids {
		if aid == "" {
			continue
		}
		var n int
		if err := s.db.QueryRowContext(ctx, s.rb(`SELECT COUNT(*) FROM evidence_artifacts WHERE id = ? AND run_id = ?`),
			aid, runID).Scan(&n); err != nil || n == 0 {
			return apperr.Invalid("evidence.errors.artifact_not_of_run", "id", aid)
		}
	}
	return nil
}

// The runner's metrics as stored: a JSON object, '{}' when absent. Past maxMetricsBytes the per-step
// list goes first (the metrics artifact keeps it), then everything: a result is never refused for its
// timing.
func runMetrics(raw json.RawMessage) (string, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return "{}", nil
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(raw, &obj); err != nil || obj == nil {
		return "", apperr.Invalid("evidence.errors.metrics_invalid")
	}
	if len(raw) <= maxMetricsBytes {
		return string(raw), nil
	}
	delete(obj, "steps")
	obj["steps_dropped"] = json.RawMessage("true")
	b, err := json.Marshal(obj)
	if err != nil || len(b) > maxMetricsBytes {
		return `{"steps_dropped":true}`, nil
	}
	return string(b), nil
}

const artifactCols = `id, workspace_id, run_id, kind, filename, mime_type, size, path, created_at`

func scanArtifact(r rowScanner) (Artifact, error) {
	var a Artifact
	err := r.Scan(&a.ID, &a.WorkspaceID, &a.RunID, &a.Kind, &a.Filename, &a.MimeType, &a.Size, &a.Path, &a.CreatedAt)
	a.CreatedAt = a.CreatedAt.UTC()
	return a, err
}

func (s *Store) RunAcceptsArtifacts(ctx context.Context, ws, batchID, runID string) error {
	status, err := s.runInBatch(ctx, ws, batchID, runID)
	if err != nil {
		return err
	}
	if status != RunRunning {
		return apperr.Conflict("evidence.errors.run_not_running")
	}
	return nil
}

func (s *Store) AddArtifact(ctx context.Context, a Artifact) (*Artifact, error) {
	a.ID, a.CreatedAt = newID(), time.Now().UTC()
	_, err := s.db.ExecContext(ctx, s.rb(`INSERT INTO evidence_artifacts (`+artifactCols+`) VALUES (?,?,?,?,?,?,?,?,?)`),
		a.ID, a.WorkspaceID, a.RunID, a.Kind, a.Filename, a.MimeType, a.Size, a.Path, a.CreatedAt)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.insert_artifact")
	}
	return &a, nil
}

func (s *Store) GetArtifact(ctx context.Context, ws, id string) (*Artifact, error) {
	a, err := scanArtifact(s.db.QueryRowContext(ctx, s.rb(`SELECT `+artifactCols+` FROM evidence_artifacts
		WHERE workspace_id = ? AND id = ?`), ws, id))
	if err != nil {
		return nil, notFound(err, "evidence.errors.artifact_not_found", "id", id)
	}
	return &a, nil
}

func (s *Store) ListArtifacts(ctx context.Context, ws, runID string) ([]Artifact, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT `+artifactCols+` FROM evidence_artifacts
		WHERE workspace_id = ? AND run_id = ? ORDER BY created_at, id`), ws, runID)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_artifacts")
	}
	defer rows.Close()
	out := []Artifact{}
	for rows.Next() {
		a, scanErr := scanArtifact(rows)
		if scanErr != nil {
			return nil, apperr.Wrap(scanErr, "evidence.errors.list_artifacts")
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *Store) StorageBytes(ctx context.Context, ws string) (int64, error) {
	var n sql.NullInt64
	err := s.db.QueryRowContext(ctx, s.rb(`SELECT SUM(size) FROM evidence_artifacts WHERE workspace_id = ?`), ws).Scan(&n)
	return n.Int64, err
}

const recordingCols = `id, workspace_id, case_id, environment_id, chat_id, status, created_by, created_at, saved_at`

func scanRecording(r rowScanner) (Recording, error) {
	var rec Recording
	var saved sql.NullTime
	err := r.Scan(&rec.ID, &rec.WorkspaceID, &rec.CaseID, &rec.EnvironmentID, &rec.ChatID, &rec.Status,
		&rec.CreatedBy, &rec.CreatedAt, &saved)
	rec.CreatedAt, rec.SavedAt = rec.CreatedAt.UTC(), timePtr(saved)
	return rec, err
}

func (s *Store) CreateRecording(ctx context.Context, ws, caseID, envID, chatID, author string) (*Recording, error) {
	if _, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_recordings SET status = 'closed'
		WHERE workspace_id = ? AND case_id = ? AND status = 'open'`), ws, caseID); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.insert_recording")
	}
	rec := Recording{ID: newID(), WorkspaceID: ws, CaseID: caseID, EnvironmentID: envID, ChatID: chatID,
		Status: RecordingOpen, CreatedBy: author, CreatedAt: time.Now().UTC()}
	_, err := s.db.ExecContext(ctx, s.rb(`INSERT INTO evidence_recordings (`+recordingCols+`) VALUES (?,?,?,?,?,?,?,?,?)`),
		rec.ID, ws, caseID, envID, chatID, rec.Status, author, rec.CreatedAt, nil)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.insert_recording")
	}
	return &rec, nil
}

func (s *Store) OpenRecordingForChat(ctx context.Context, ws, chatID string) (*Recording, error) {
	rec, err := scanRecording(s.db.QueryRowContext(ctx, s.rb(`SELECT `+recordingCols+` FROM evidence_recordings
		WHERE workspace_id = ? AND chat_id = ? AND status = 'open' ORDER BY created_at DESC LIMIT 1`), ws, chatID))
	if err != nil {
		return nil, notFound(err, "evidence.errors.no_recording")
	}
	return &rec, nil
}

func (s *Store) IsRecordingChat(ctx context.Context, chatID string) bool {
	var n int
	err := s.db.QueryRowContext(ctx, s.rb(`SELECT COUNT(*) FROM evidence_recordings WHERE chat_id = ? AND status = 'open'`),
		chatID).Scan(&n)
	return err == nil && n > 0
}

func (s *Store) MarkRecordingSaved(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, s.rb(`UPDATE evidence_recordings SET status = 'saved', saved_at = ? WHERE id = ?`),
		time.Now().UTC(), id)
	return err
}

func (s *Store) ListRecordings(ctx context.Context, ws, caseID string) ([]Recording, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT `+recordingCols+` FROM evidence_recordings
		WHERE workspace_id = ? AND case_id = ? ORDER BY created_at DESC LIMIT 20`), ws, caseID)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_recordings")
	}
	defer rows.Close()
	out := []Recording{}
	for rows.Next() {
		rec, scanErr := scanRecording(rows)
		if scanErr != nil {
			return nil, apperr.Wrap(scanErr, "evidence.errors.list_recordings")
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *Store) Summary(ctx context.Context, ws, projectID string, withUnassigned bool) (*Summary, error) {
	sum := &Summary{Counts: map[string]int{}}
	where, args := "workspace_id = ?", []any{ws}
	if cond, cargs := projectCond("project_id", projectID, withUnassigned); cond != "" {
		where += " AND " + cond
		args = append(args, cargs...)
	}
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT status, COUNT(*), COUNT(*) FILTER (WHERE take IS NOT NULL)
		FROM evidence_cases WHERE `+where+` GROUP BY status`), args...)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.summary")
	}
	if scanErr := scanSummaryCounts(rows, sum); scanErr != nil {
		return nil, apperr.Wrap(scanErr, "evidence.errors.summary")
	}
	if err = s.db.QueryRowContext(ctx, s.rb(`SELECT COUNT(*) FROM evidence_runs WHERE workspace_id = ?
		AND status IN ('queued', 'running') AND case_id IN (SELECT id FROM evidence_cases WHERE `+where+`)`),
		append([]any{ws}, args...)...).Scan(&sum.Running); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.summary")
	}
	batchProject := projectID
	if withUnassigned {
		batchProject = ""
	}
	bs, err := s.ListBatches(ctx, ws, "", batchProject, 1)
	if err != nil {
		return nil, err
	}
	if len(bs) > 0 {
		sum.LastBatch = &bs[0]
	}
	return sum, nil
}

// countBy runs a query of (key, count) rows into a map.
func (s *Store) countBy(ctx context.Context, query string, args ...any) (map[string]int, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(query), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	counts := map[string]int{}
	for rows.Next() {
		var k string
		var n int
		if err := rows.Scan(&k, &n); err != nil {
			return nil, err
		}
		counts[k] = n
	}
	return counts, rows.Err()
}

// queryIDs runs a query whose one column is an id (on the database or inside a transaction).
func (s *Store) queryIDs(ctx context.Context, q queryRows, query string, args ...any) ([]string, error) {
	rows, err := q.QueryContext(ctx, s.rb(query), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func scanSummaryCounts(rows *sql.Rows, sum *Summary) error {
	defer rows.Close()
	for rows.Next() {
		var st string
		var n, rec int
		if err := rows.Scan(&st, &n, &rec); err != nil {
			return err
		}
		sum.Counts[st] = n
		sum.Cases += n
		sum.Recorded += rec
	}
	return rows.Err()
}

func likeEscape(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}
