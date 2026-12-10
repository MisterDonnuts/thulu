package evidence

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

// RunOutcomeSQL reads a run's outcome, mapping runs from before the outcome column from their
// status. NULL while the run is queued or running.
func RunOutcomeSQL(alias string) string {
	a := alias + "."
	//i18n:ignore SQL fragment
	return `COALESCE(NULLIF(` + a + `outcome, ''), CASE ` + a + `status WHEN 'pass' THEN 'pass' WHEN 'fail' THEN 'fail'
		WHEN 'blocked' THEN 'blocked' WHEN 'error' THEN 'not_run' WHEN 'canceled' THEN 'not_run' END)`
}

// legacyOutcome is RunOutcomeSQL for a scanned run: ” while it is open.
func legacyOutcome(status string) string {
	switch status {
	case RunPass, RunFail, RunBlocked:
		return status
	case RunError, RunCanceled:
		return OutcomeNotRun
	}
	return ""
}

// Kinds that only set the stage: a failure on them or before the first other step means the app
// never answered.
var setupKinds = map[string]bool{"goto": true, "viewport": true, "beat": true, "hold": true, "note": true}

type takeSteps struct {
	Title       string `json:"title"`
	ChangesData bool   `json:"changes_data"`
	Steps       []struct {
		Kind       string `json:"kind"`
		Label      string `json:"label"`
		Case       string `json:"case"`
		SideEffect bool   `json:"side_effect"`
	} `json:"steps"`
}

func parseTakeSteps(take json.RawMessage) takeSteps {
	var t takeSteps
	if len(take) == 0 || json.Unmarshal(take, &t) != nil {
		return takeSteps{}
	}
	return t
}

// RunOutcome says what a finished run means for its case. A fail that measured nothing and stopped at
// or before the take's first interaction is the app not answering: not_run, app_unavailable.
func RunOutcome(r *Run, take json.RawMessage) (outcome, cause string) {
	switch r.Status {
	case RunPass:
		return OutcomePass, ""
	case RunBlocked:
		return OutcomeBlocked, ""
	case RunError, RunCanceled:
		cause = RunnerCause(r.Error)
		if cause == "" {
			cause = CauseRunnerLost
		}
		return OutcomeNotRun, cause
	case RunFail:
	default:
		return "", ""
	}
	for _, c := range r.Checks {
		if c.Measured {
			return OutcomeFail, ""
		}
	}
	if len(r.Failures) == 0 {
		return OutcomeFail, ""
	}
	first := -1
	for i, st := range parseTakeSteps(take).Steps {
		if !setupKinds[st.Kind] {
			first = i
			break
		}
	}
	if first < 0 || r.Failures[0].Step <= first {
		return OutcomeNotRun, CauseAppUnavailable
	}
	return OutcomeFail, ""
}

// BatchKind is a batch's square: none when nothing could run, bad on a failure, warn on a block.
func BatchKind(b Batch) string {
	switch {
	case b.Passed+b.Failed+b.Blocked == 0:
		return "none"
	case b.Failed > 0:
		return "bad"
	case b.Blocked > 0:
		return "warn"
	}
	return "ok"
}

type queryer interface {
	execer
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// resultOfRun records a finished run as its case's last result on the environment and recomputes
// the case's status.
func (s *Store) resultOfRun(ctx context.Context, tx queryer, runID string) error {
	var caseID, envID, batchID, ws, status, outcome, envKind, branch, defBranch, caseState, caseProject string
	var finished sql.NullTime
	err := tx.QueryRowContext(ctx, s.rb(`SELECT r.case_id, r.environment_id, r.batch_id, r.workspace_id, r.status,
			`+RunOutcomeSQL("r")+`, r.finished_at, COALESCE(e.kind, ''), b.source_branch,
			COALESCE(NULLIF(p.default_branch, ''), 'main'), c.state, c.project_id
		FROM evidence_runs r JOIN evidence_batches b ON b.id = r.batch_id
		JOIN evidence_cases c ON c.id = r.case_id
		LEFT JOIN evidence_environments e ON e.id = r.environment_id
		LEFT JOIN projects p ON e.project_id <> '' AND p.id = e.project_id
		WHERE r.id = ?`), runID).Scan(&caseID, &envID, &batchID, &ws, &status, &outcome, &finished, &envKind, &branch,
		&defBranch, &caseState, &caseProject)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.update_case")
	}
	if outcome == "" || !finished.Valid {
		return nil
	}
	// A task branch on a Sandbox never becomes the library's last result.
	if envKind == KindSandbox && branch != "" && branch != defBranch {
		return nil
	}
	if err := s.writeCaseResult(ctx, tx, caseResultRow{caseID: caseID, envID: envID, ws: ws, runID: runID,
		batchID: batchID, status: status, outcome: outcome, at: finished.Time.UTC(), envKind: envKind,
		caseState: caseState, projectID: caseProject}); err != nil {
		return err
	}
	return s.recomputeCaseStatus(ctx, tx, caseID)
}

type caseResultRow struct {
	caseID, envID, ws, runID, batchID, status, outcome string
	at                                                 time.Time
	envKind, caseState, projectID                      string
}

func (s *Store) writeCaseResult(ctx context.Context, tx queryer, n caseResultRow) error {
	var old struct {
		outcome  string
		since    time.Time
		at       time.Time
		lastPass string
		lastAt   sql.NullTime
	}
	err := tx.QueryRowContext(ctx, s.rb(`SELECT outcome, since, finished_at, last_pass_run_id, last_pass_at
		FROM evidence_case_results WHERE case_id = ? AND environment_id = ? FOR UPDATE`), n.caseID, n.envID).Scan(
		&old.outcome, &old.since, &old.at, &old.lastPass, &old.lastAt)
	exists := true
	switch {
	case errors.Is(err, sql.ErrNoRows):
		exists = false
	case err != nil:
		return apperr.Wrap(err, "evidence.errors.update_case")
	}
	if exists && old.at.After(n.at) {
		return nil
	}
	since, lastPass, lastAt := n.at, "", sql.NullTime{}
	if exists {
		lastPass, lastAt = old.lastPass, old.lastAt
		if old.outcome == n.outcome {
			since = old.since
		}
	}
	if n.outcome == OutcomePass {
		lastPass, lastAt = n.runID, sql.NullTime{Time: n.at, Valid: true}
	}
	if _, err = tx.ExecContext(ctx, s.rb(`INSERT INTO evidence_case_results (case_id, environment_id, workspace_id, run_id,
		batch_id, status, outcome, finished_at, since, last_pass_run_id, last_pass_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT (case_id, environment_id) DO UPDATE SET run_id = EXCLUDED.run_id, batch_id = EXCLUDED.batch_id,
			status = EXCLUDED.status, outcome = EXCLUDED.outcome, finished_at = EXCLUDED.finished_at,
			since = EXCLUDED.since, last_pass_run_id = EXCLUDED.last_pass_run_id, last_pass_at = EXCLUDED.last_pass_at`),
		n.caseID, n.envID, n.ws, n.runID, n.batchID, n.status, n.outcome, n.at, since, lastPass, lastAt); err != nil {
		return apperr.Wrap(err, "evidence.errors.update_case")
	}
	if exists && old.outcome == OutcomePass && n.outcome == OutcomeFail && n.envKind != KindSandbox &&
		n.caseState == StateLibrary {
		if _, err = tx.ExecContext(ctx, s.rb(`INSERT INTO evidence_breaks (id, workspace_id, project_id, case_id,
			environment_id, run_id, batch_id, at) VALUES (?,?,?,?,?,?,?,?)`), newID(), n.ws, n.projectID, n.caseID,
			n.envID, n.runID, n.batchID, n.at); err != nil {
			return apperr.Wrap(err, "evidence.errors.update_case")
		}
	}
	return nil
}

var outcomeRank = map[string]int{OutcomePass: 1, OutcomeFlaky: 2, OutcomeBlocked: 3, OutcomeFail: 4}

// recomputeCaseStatus: the worst outcome across the case's environments, not_run ignored. When every
// environment says not_run the status stays as it was.
func (s *Store) recomputeCaseStatus(ctx context.Context, tx queryer, caseID string) error {
	var worst sql.NullString
	var last sql.NullTime
	err := tx.QueryRowContext(ctx, s.rb(`SELECT
			(SELECT outcome FROM evidence_case_results WHERE case_id = ? AND outcome <> 'not_run'
				ORDER BY CASE outcome WHEN 'fail' THEN 4 WHEN 'blocked' THEN 3 WHEN 'flaky' THEN 2 ELSE 1 END DESC LIMIT 1),
			(SELECT MAX(finished_at) FROM evidence_case_results WHERE case_id = ?)`), caseID, caseID).Scan(&worst, &last)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.update_case")
	}
	if !last.Valid {
		return nil
	}
	if worst.Valid && outcomeRank[worst.String] > 0 {
		_, err = tx.ExecContext(ctx, s.rb(`UPDATE evidence_cases SET status = ?, last_run_at = ? WHERE id = ?`),
			worst.String, last.Time.UTC(), caseID)
	} else {
		_, err = tx.ExecContext(ctx, s.rb(`UPDATE evidence_cases SET last_run_at = ? WHERE id = ?`), last.Time.UTC(), caseID)
	}
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.update_case")
	}
	return nil
}
