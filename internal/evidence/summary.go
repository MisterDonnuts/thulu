package evidence

import (
	"context"
	"database/sql"
	"sort"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

// Shapes shared by the Pruebas responses (docs/evidence.md, API).

type EnvRef struct {
	ID           string `json:"id"`
	Label        string `json:"label"`
	Kind         string `json:"kind"`
	IsProduction bool   `json:"is_production"`
}

// A batch as one square of a strip.
type Square struct {
	BatchID     string   `json:"batch_id"`
	Status      string   `json:"status"` // queued or running: the counts are partial, Kind is no result yet
	Kind        string   `json:"kind"`
	Passed      int      `json:"passed"`
	Total       int      `json:"total"`
	At          string   `json:"at"`
	Trigger     string   `json:"trigger"`
	TriggerRef  string   `json:"trigger_ref"`
	TaskID      string   `json:"task_id"`
	BoardID     string   `json:"board_id"`
	FailedKeys  []string `json:"failed_keys"`
	BlockedKeys []string `json:"blocked_keys"`
}

// One run of one case.
type RunSquare struct {
	RunID   string `json:"run_id"`
	BatchID string `json:"batch_id"`
	Outcome string `json:"outcome"`
	At      string `json:"at"`
}

// Something to tell the person; the UI translates Kind.
type Notice struct {
	Kind    string         `json:"kind"`
	Args    map[string]any `json:"args"`
	HrefTab string         `json:"href_tab"`
}

const squareKeys = 5

func rfc(t time.Time) string { return t.UTC().Format(time.RFC3339) }

func squareAt(b *Batch) time.Time {
	if b.FinishedAt != nil {
		return *b.FinishedAt
	}
	return b.CreatedAt
}

// squaresOf turns batches into squares, in the order given, with the keys of what failed or was
// blocked (at most five each, by position).
func (s *Store) squaresOf(ctx context.Context, bs []Batch, refs *taskRefs) ([]Square, error) {
	out := make([]Square, len(bs))
	if len(bs) == 0 {
		return out, nil
	}
	ids := make([]any, len(bs))
	index := map[string]int{}
	for i := range bs {
		b := &bs[i]
		_, board := refs.get(ctx, b.TaskID)
		out[i] = Square{BatchID: b.ID, Status: b.Status, Kind: b.Kind, Passed: b.Passed, Total: b.Total, At: rfc(squareAt(b)),
			Trigger: b.Trigger, TriggerRef: b.TriggerRef, TaskID: b.TaskID, BoardID: board,
			FailedKeys: []string{}, BlockedKeys: []string{}}
		ids[i] = b.ID
		index[b.ID] = i
	}
	o := RunOutcomeSQL("r")
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT r.batch_id, c.key, `+o+` FROM evidence_runs r
		JOIN evidence_cases c ON c.id = r.case_id
		WHERE r.batch_id IN (`+placeholders(len(bs))+`) AND `+o+` IN ('fail', 'blocked')
		ORDER BY r.batch_id, r.position`), ids...)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_batches")
	}
	defer rows.Close()
	for rows.Next() {
		var batchID, key, outcome string
		if err = rows.Scan(&batchID, &key, &outcome); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.list_batches")
		}
		sq := &out[index[batchID]]
		switch {
		case outcome == OutcomeFail && len(sq.FailedKeys) < squareKeys && !containsStr(sq.FailedKeys, key):
			sq.FailedKeys = append(sq.FailedKeys, key)
		case outcome == OutcomeBlocked && len(sq.BlockedKeys) < squareKeys && !containsStr(sq.BlockedKeys, key):
			sq.BlockedKeys = append(sq.BlockedKeys, key)
		}
	}
	return out, rows.Err()
}

// Runs on a Sandbox count for a case's history only on the default branch, as for its results.
//
//i18n:ignore SQL fragment
const mainLineCond = `NOT EXISTS (SELECT 1 FROM evidence_batches hb JOIN evidence_environments he ON he.id = hb.environment_id
	LEFT JOIN projects hp ON hp.id = he.project_id
	WHERE hb.id = r.batch_id AND he.kind = 'sandbox' AND hb.source_branch <> ''
	AND hb.source_branch <> COALESCE(NULLIF(hp.default_branch, ''), 'main'))`

// caseHistory: the last n finished runs of a case on an environment, oldest first.
func (s *Store) caseHistory(ctx context.Context, caseID, envID string, n int) ([]RunSquare, error) {
	o := RunOutcomeSQL("r")
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT r.id, r.batch_id, `+o+`, r.finished_at FROM evidence_runs r
		WHERE r.case_id = ? AND r.environment_id = ? AND r.finished_at IS NOT NULL AND `+o+` IS NOT NULL
		AND `+mainLineCond+`
		ORDER BY r.finished_at DESC LIMIT ?`), caseID, envID, n)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_runs")
	}
	defer rows.Close()
	out := []RunSquare{}
	for rows.Next() {
		var rs RunSquare
		var at time.Time
		if err = rows.Scan(&rs.RunID, &rs.BatchID, &rs.Outcome, &at); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.list_runs")
		}
		rs.At = rfc(at)
		out = append(out, rs)
	}
	if err = rows.Err(); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_runs")
	}
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return out, nil
}

type PassRate struct {
	Passed int `json:"passed"`
	Total  int `json:"total"`
}

type EscapedBreak struct {
	CaseKey        string `json:"case_key"`
	Environment    string `json:"environment"`
	BatchID        string `json:"batch_id"`
	CollectionName string `json:"collection_name"`
	At             string `json:"at"`
}

type Breaks struct {
	// Filled by the API from task data (fail verdicts in the last 30 days).
	Stopped     int           `json:"stopped"`
	Escaped     int           `json:"escaped"`
	EscapedLast *EscapedBreak `json:"escaped_last"`
}

type NameRef struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type Critical struct {
	Covered int       `json:"covered"`
	Total   int       `json:"total"`
	Missing []NameRef `json:"missing"`
}

type SummaryRow struct {
	CollectionID   string   `json:"collection_id"`
	CollectionName string   `json:"collection_name"`
	Environment    EnvRef   `json:"environment"`
	Trigger        string   `json:"trigger"`
	Schedule       string   `json:"schedule"`
	ScheduleTZ     string   `json:"schedule_tz"`
	Squares        []Square `json:"squares"`
	Last           *Square  `json:"last"`
}

type LibraryFailing struct {
	CaseID      string      `json:"case_id"`
	Key         string      `json:"key"`
	Title       string      `json:"title"`
	Environment EnvRef      `json:"environment"`
	Outcome     string      `json:"outcome"`
	Since       string      `json:"since"`
	History     []RunSquare `json:"history"`
	NeedKind    string      `json:"need_kind"`
	NeedLabel   string      `json:"need_label"`
	Action      string      `json:"action"`
	ActionRef   string      `json:"action_ref"`
}

type LibrarySummary struct {
	PassRate30d PassRate         `json:"pass_rate_30d"`
	Breaks      Breaks           `json:"breaks"`
	Critical    Critical         `json:"critical"`
	Rows        []SummaryRow     `json:"rows"`
	Failing     []LibraryFailing `json:"failing"`
}

const (
	summaryRowSquares = 14
	summaryFailingMax = 20
	historyShort      = 10
)

// LibrarySummary is the library half of Resumen. Breaks.Stopped comes from task data (the API).
func (s *Store) LibrarySummary(ctx context.Context, ws, projectID string, now time.Time) (*LibrarySummary, error) {
	out := &LibrarySummary{Rows: []SummaryRow{}, Failing: []LibraryFailing{}, Critical: Critical{Missing: []NameRef{}}}
	since := now.Add(-30 * 24 * time.Hour)
	if err := s.passRate(ctx, ws, projectID, since, &out.PassRate30d); err != nil {
		return nil, err
	}
	if err := s.escapedBreaks(ctx, ws, projectID, since, &out.Breaks); err != nil {
		return nil, err
	}
	if err := s.criticalCoverage(ctx, ws, projectID, &out.Critical); err != nil {
		return nil, err
	}
	_, refs, err := s.envRefs(ctx, ws)
	if err != nil {
		return nil, err
	}
	if out.Rows, err = s.summaryRows(ctx, ws, projectID, refs); err != nil {
		return nil, err
	}
	if out.Failing, err = s.failingCases(ctx, ws, projectID, refs); err != nil {
		return nil, err
	}
	return out, nil
}

// passRate counts the library's runs of the project in the window: every run on one of its
// environments (a collection's, also one deleted since, whose batches stay in Corridas, and Correr
// ahora from the Biblioteca or the case page), plus, on a workspace environment that belongs to no
// project, the runs of its collections and of its cases. Runs of drafts and candidates, and runs
// on a task branch, never become a case's result (resultOfRun), so they do not count either.
func (s *Store) passRate(ctx context.Context, ws, projectID string, since time.Time, out *PassRate) error {
	o := RunOutcomeSQL("r")
	err := s.db.QueryRowContext(ctx, s.rb(`SELECT COUNT(*) FILTER (WHERE `+o+` = 'pass'),
			COUNT(*) FILTER (WHERE `+o+` IN ('pass', 'fail', 'blocked', 'flaky'))
		FROM evidence_runs r JOIN evidence_batches b ON b.id = r.batch_id
		JOIN evidence_environments e ON e.id = b.environment_id
		JOIN evidence_cases k ON k.id = r.case_id
		LEFT JOIN evidence_collections c ON c.id = b.collection_id
		LEFT JOIN projects p ON p.id = e.project_id
		WHERE b.workspace_id = ? AND b.created_at >= ? AND k.state = 'library'
			AND (e.project_id = ? OR (e.project_id = '' AND (k.project_id = ? OR c.project_id = ?)))
			AND (e.kind <> 'sandbox' OR b.source_branch = '' OR b.source_branch = COALESCE(NULLIF(p.default_branch, ''), 'main'))`),
		ws, since, projectID, projectID, projectID).Scan(&out.Passed, &out.Total)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.summary")
	}
	return nil
}

func (s *Store) escapedBreaks(ctx context.Context, ws, projectID string, since time.Time, b *Breaks) error {
	if err := s.db.QueryRowContext(ctx, s.rb(`SELECT COUNT(*) FROM evidence_breaks
		WHERE workspace_id = ? AND project_id = ? AND at >= ?`), ws, projectID, since).Scan(&b.Escaped); err != nil {
		return apperr.Wrap(err, "evidence.errors.summary")
	}
	if b.Escaped == 0 {
		return nil
	}
	var e EscapedBreak
	var at time.Time
	err := s.db.QueryRowContext(ctx, s.rb(`SELECT COALESCE(k.key, ''),
			COALESCE(NULLIF(pe.display_name, ''), pe.name, e.name, ''), x.batch_id, COALESCE(col.name, ''), x.at
		FROM evidence_breaks x LEFT JOIN evidence_cases k ON k.id = x.case_id
		LEFT JOIN evidence_environments e ON e.id = x.environment_id
		LEFT JOIN project_environments pe ON e.kind = 'project' AND pe.id = e.project_environment_id
		LEFT JOIN evidence_batches b ON b.id = x.batch_id
		LEFT JOIN evidence_collections col ON col.id = b.collection_id
		WHERE x.workspace_id = ? AND x.project_id = ? AND x.at >= ? ORDER BY x.at DESC LIMIT 1`), ws, projectID, since).Scan(
		&e.CaseKey, &e.Environment, &e.BatchID, &e.CollectionName, &at)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.summary")
	}
	e.At = rfc(at)
	b.EscapedLast = &e
	return nil
}

func (s *Store) criticalCoverage(ctx context.Context, ws, projectID string, c *Critical) error {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT f.id, f.name, EXISTS (SELECT 1 FROM evidence_cases k
			JOIN evidence_case_results cr ON cr.case_id = k.id
			WHERE k.feature_id = f.id AND k.state = 'library' AND cr.outcome = 'pass')
		FROM evidence_features f WHERE f.workspace_id = ? AND f.project_id = ? AND f.critical AND f.status = 'active'
		ORDER BY f.position, LOWER(f.name)`), ws, projectID)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.summary")
	}
	defer rows.Close()
	for rows.Next() {
		var n NameRef
		var covered bool
		if err = rows.Scan(&n.ID, &n.Name, &covered); err != nil {
			return apperr.Wrap(err, "evidence.errors.summary")
		}
		c.Total++
		if covered {
			c.Covered++
		} else {
			c.Missing = append(c.Missing, n)
		}
	}
	return rows.Err()
}

func (s *Store) summaryRows(ctx context.Context, ws, projectID string, refs map[string]EnvRef) ([]SummaryRow, error) {
	cols, err := s.collectionsWhere(ctx, `c.workspace_id = ? AND c.project_id = ?`, ws, projectID)
	if err != nil {
		return nil, err
	}
	out := []SummaryRow{}
	tr := s.newTaskRefs()
	for i := range cols {
		c := &cols[i]
		envs := []EnvRef{}
		for _, id := range c.EnvironmentIDs {
			if ref, ok := refs[id]; ok {
				envs = append(envs, ref)
			}
		}
		sort.SliceStable(envs, func(a, b int) bool { return strings.ToLower(envs[a].Label) < strings.ToLower(envs[b].Label) })
		for _, env := range envs {
			bs, err := s.findCollectionBatches(ctx, ws, c.ID, env.ID, summaryRowSquares)
			if err != nil {
				return nil, err
			}
			sq, err := s.squaresOf(ctx, bs, tr)
			if err != nil {
				return nil, err
			}
			row := SummaryRow{CollectionID: c.ID, CollectionName: c.Name, Environment: env, Trigger: c.Trigger,
				Schedule: c.Schedule, ScheduleTZ: c.ScheduleTZ, Squares: reverseSquares(sq)}
			if len(sq) > 0 {
				last := sq[0]
				row.Last = &last
			}
			out = append(out, row)
		}
	}
	return out, nil
}

func (s *Store) failingCases(ctx context.Context, ws, projectID string, refs map[string]EnvRef) ([]LibraryFailing, error) {
	found, err := s.failingResults(ctx, ws, projectID)
	if err != nil {
		return nil, err
	}
	out := []LibraryFailing{}
	for i := range found {
		r := &found[i]
		f := r.f
		f.Environment = refs[r.envID]
		if f.Environment.ID == "" {
			f.Environment = EnvRef{ID: r.envID}
		}
		if f.History, err = s.caseHistory(ctx, f.CaseID, r.envID, historyShort); err != nil {
			return nil, err
		}
		s.failingAction(ctx, ws, &f, r.run)
		out = append(out, f)
	}
	return out, nil
}

type failingResult struct {
	f     LibraryFailing
	envID string
	run   string
}

func (s *Store) failingResults(ctx context.Context, ws, projectID string) ([]failingResult, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT k.id, k.key, k.title, cr.environment_id, cr.outcome, cr.since, cr.run_id
		FROM evidence_case_results cr JOIN evidence_cases k ON k.id = cr.case_id
		WHERE k.workspace_id = ? AND k.project_id = ? AND k.state = 'library' AND cr.outcome IN ('fail', 'blocked', 'flaky')
		ORDER BY cr.since DESC LIMIT ?`), ws, projectID, summaryFailingMax)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.summary")
	}
	defer rows.Close()
	var found []failingResult
	for rows.Next() {
		var r failingResult
		var since time.Time
		if err := rows.Scan(&r.f.CaseID, &r.f.Key, &r.f.Title, &r.envID, &r.f.Outcome, &since, &r.run); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.summary")
		}
		r.f.Since = rfc(since)
		found = append(found, r)
	}
	if err := rows.Err(); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.summary")
	}
	return found, nil
}

// failingAction says what the row offers: the video of a fail, the account a blocked run needs, else
// the runs.
func (s *Store) failingAction(ctx context.Context, ws string, f *LibraryFailing, runID string) {
	f.Action = "runs"
	switch f.Outcome {
	case OutcomeFail:
		f.Action, f.ActionRef = "video", runID
	case OutcomeBlocked:
		run, err := s.GetRun(ctx, ws, runID)
		if err != nil {
			return
		}
		for _, fl := range run.Failures {
			if !needKinds[fl.Kind] {
				continue
			}
			f.NeedKind, f.NeedLabel = fl.Kind, fl.Label
			if fl.Kind == "account" || fl.Kind == "third_party_account" {
				f.Action = "account"
			}
			return
		}
	}
}

// ProjectLibraryStats are a project's library counts for the projects list.
type ProjectLibraryStats struct {
	LibraryCases      int
	LibraryPassing    int
	Failing           int
	Flaky             int
	Collections       int
	CandidatesPending int
	FailingFirst      *LibraryFailing
}

func (s *Store) ProjectLibraryStats(ctx context.Context, ws string) (map[string]*ProjectLibraryStats, error) {
	out := map[string]*ProjectLibraryStats{}
	get := func(p string) *ProjectLibraryStats {
		if out[p] == nil {
			out[p] = &ProjectLibraryStats{}
		}
		return out[p]
	}
	if err := s.caseCountsByProject(ctx, ws, get); err != nil {
		return nil, err
	}
	for _, q := range []struct {
		sql string
		set func(*ProjectLibraryStats, int)
	}{
		{`SELECT project_id, COUNT(*) FROM evidence_collections WHERE workspace_id = ? GROUP BY project_id`,
			func(p *ProjectLibraryStats, n int) { p.Collections = n }},
		{`SELECT project_id, COUNT(*) FROM evidence_candidates WHERE workspace_id = ? AND state = 'pending'
			AND pair_of = '' GROUP BY project_id`,
			func(p *ProjectLibraryStats, n int) { p.CandidatesPending = n }},
	} {
		if err := s.countByProject(ctx, q.sql, ws, func(p string, n int) { q.set(get(p), n) }); err != nil {
			return nil, err
		}
	}
	if err := s.firstFailingByProject(ctx, ws, get); err != nil {
		return nil, err
	}
	for _, st := range out {
		if st.FailingFirst != nil {
			if e, err := s.envByID(ctx, st.FailingFirst.Environment.ID); err == nil {
				st.FailingFirst.Environment = s.envRef(ctx, e)
			}
		}
	}
	return out, nil
}

func (s *Store) caseCountsByProject(ctx context.Context, ws string, get func(string) *ProjectLibraryStats) error {
	// Archived cases keep a project listed but stay out of every count: the Biblioteca lists them
	// apart ("Archivados 1"), so "8 en biblioteca" for 7 cases plus one archived read wrong.
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT project_id, COUNT(*) FILTER (WHERE state = 'library'),
			COUNT(*) FILTER (WHERE state = 'library' AND status = 'pass'),
			COUNT(*) FILTER (WHERE state = 'library' AND status IN ('fail', 'blocked', 'flaky')),
			COUNT(*) FILTER (WHERE state = 'library' AND status = 'flaky')
		FROM evidence_cases WHERE workspace_id = ? AND state IN ('library', 'archived') GROUP BY project_id`), ws)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.summary")
	}
	defer rows.Close()
	for rows.Next() {
		var p string
		var st ProjectLibraryStats
		if err := rows.Scan(&p, &st.LibraryCases, &st.LibraryPassing, &st.Failing, &st.Flaky); err != nil {
			return apperr.Wrap(err, "evidence.errors.summary")
		}
		*get(p) = st
	}
	if err := rows.Err(); err != nil {
		return apperr.Wrap(err, "evidence.errors.summary")
	}
	return nil
}

// firstFailingByProject sets the first failing (case, env) of each project, for "EV-14 falla en Staging".
func (s *Store) firstFailingByProject(ctx context.Context, ws string, get func(string) *ProjectLibraryStats) error {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT DISTINCT ON (k.project_id) k.project_id, k.key, cr.environment_id
		FROM evidence_case_results cr JOIN evidence_cases k ON k.id = cr.case_id
		WHERE k.workspace_id = ? AND k.state = 'library' AND cr.outcome IN ('fail', 'blocked')
		ORDER BY k.project_id, cr.since DESC`), ws)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.summary")
	}
	defer rows.Close()
	for rows.Next() {
		var p, key, env string
		if err := rows.Scan(&p, &key, &env); err != nil {
			return apperr.Wrap(err, "evidence.errors.summary")
		}
		get(p).FailingFirst = &LibraryFailing{Key: key, Environment: EnvRef{ID: env}}
	}
	if err := rows.Err(); err != nil {
		return apperr.Wrap(err, "evidence.errors.summary")
	}
	return nil
}

func (s *Store) countByProject(ctx context.Context, q, ws string, set func(string, int)) error {
	rows, err := s.db.QueryContext(ctx, s.rb(q), ws)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.summary")
	}
	defer rows.Close()
	for rows.Next() {
		var p string
		var n int
		if err = rows.Scan(&p, &n); err != nil {
			return apperr.Wrap(err, "evidence.errors.summary")
		}
		set(p, n)
	}
	return rows.Err()
}

// nullTime is a small helper for optional timestamps in scans.
func nullTimeStr(t sql.NullTime) string {
	if !t.Valid {
		return ""
	}
	return rfc(t.Time)
}
