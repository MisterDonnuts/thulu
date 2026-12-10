package task

import (
	"context"
	"encoding/json"
	"sort"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

// Task-side numbers for Pruebas. Tasks are restricted with EXISTS on
// task_projects, never a JOIN: a task on two projects must count once.

//i18n:ignore SQL fragment
const projectTaskFilter = `t.workspace_id = ? AND t.archived_at IS NULL
	AND EXISTS (SELECT 1 FROM task_projects tp WHERE tp.task_id = t.id AND tp.project_id = ?)`

type ProjectTestStats struct {
	Cases           int
	PassedWithVideo int
	Waived          int
	Rounds          int
	RoundsWithFail  int
	RoundTasks      int
	BlockedByKind   map[string]int
	Runs            int
	RunsWithVideo   int
	RunTasks        int
	Stopped30d      int
	TasksWithTests  int
	// Distinct blocked runs. BlockedByKind can add up to more: a run that lacked two things counts
	// under both kinds.
	BlockedRuns int
}

func (s *Store) ProjectTestStats(ctx context.Context, ws, projectID string, since time.Time) (ProjectTestStats, error) {
	st := ProjectTestStats{BlockedByKind: map[string]int{}}
	wrap := func(err error) (ProjectTestStats, error) {
		return st, apperr.Wrap(err, "task.errors.list_workspace_test_cases")
	}
	if err := s.db.QueryRowContext(ctx, s.rb(`SELECT COUNT(*),
			COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM test_case_runs r WHERE r.test_case_id = c.id
				AND r.verdict = 'pass' AND r.video_attachment_id <> '')),
			COUNT(*) FILTER (WHERE c.status = 'waived'),
			COUNT(DISTINCT c.task_id)
		FROM test_cases c JOIN tasks t ON t.id = c.task_id WHERE `+projectTaskFilter), ws, projectID).Scan(
		&st.Cases, &st.PassedWithVideo, &st.Waived, &st.TasksWithTests); err != nil {
		return wrap(err)
	}
	// Runs from before rounds were stamped carry round 0: together they are one round of their task.
	if err := s.db.QueryRowContext(ctx, s.rb(`SELECT COUNT(*), COUNT(*) FILTER (WHERE fails > 0), COUNT(DISTINCT task_id)
		FROM (SELECT r.task_id, r.round, COUNT(*) FILTER (WHERE r.verdict = 'fail') AS fails
			FROM test_case_runs r JOIN tasks t ON t.id = r.task_id WHERE `+projectTaskFilter+`
			GROUP BY r.task_id, r.round) x`), ws, projectID).Scan(&st.Rounds, &st.RoundsWithFail, &st.RoundTasks); err != nil {
		return wrap(err)
	}
	if err := s.blockedByKind(ctx, ws, projectID, &st); err != nil {
		return wrap(err)
	}
	if err := s.db.QueryRowContext(ctx, s.rb(`SELECT COUNT(*), COUNT(*) FILTER (WHERE r.video_attachment_id <> ''),
			COUNT(DISTINCT r.task_id), COUNT(*) FILTER (WHERE r.verdict = 'blocked'),
			COUNT(DISTINCT (r.task_id, r.test_case_id)) FILTER (WHERE r.verdict = 'fail' AND r.ran_at >= ?)
		FROM test_case_runs r JOIN tasks t ON t.id = r.task_id WHERE `+projectTaskFilter), since, ws, projectID).Scan(
		&st.Runs, &st.RunsWithVideo, &st.RunTasks, &st.BlockedRuns, &st.Stopped30d); err != nil {
		return wrap(err)
	}
	return st, nil
}

// blockedByKind counts blocked runs per need kind; a run with no needs counts as "other" and a run
// with two kinds counts under both.
func (s *Store) blockedByKind(ctx context.Context, ws, projectID string, st *ProjectTestStats) error {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT n.kind, COUNT(DISTINCT r.id)
		FROM test_case_runs r JOIN tasks t ON t.id = r.task_id,
		LATERAL (SELECT DISTINCT COALESCE(NULLIF(e->>'kind', ''), 'other') AS kind
			FROM jsonb_array_elements(CASE WHEN r.needs::jsonb = '[]'::jsonb THEN '[{"kind":"other"}]'::jsonb
				ELSE r.needs::jsonb END) e) n
		WHERE r.verdict = 'blocked' AND `+projectTaskFilter+` GROUP BY n.kind`), ws, projectID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var kind string
		var n int
		if err := rows.Scan(&kind, &n); err != nil {
			return err
		}
		st.BlockedByKind[kind] = n
	}
	return rows.Err()
}

type TestRound struct {
	Round   int       `json:"round"`
	Pass    int       `json:"pass"`
	Fail    int       `json:"fail"`
	Blocked int       `json:"blocked"`
	Waived  int       `json:"waived"`
	At      time.Time `json:"at"`
	Kind    string    `json:"kind"`
}

type TestRoundsOfTask struct {
	TaskID    string
	BoardID   string
	Title     string
	Stage     Stage
	Cases     int
	Ran       int
	UpdatedAt time.Time
	Rounds    []TestRound
}

func roundKind(r TestRound) string {
	switch {
	case r.Fail > 0:
		return "bad"
	case r.Blocked > 0:
		return "warn"
	case r.Pass > 0:
		return "ok"
	}
	return "none"
}

// ProjectTestRounds: every task of the project with test cases, with its rounds, newest task first.
// Round 0 holds the runs from before rounds were stamped and sorts first.
func (s *Store) ProjectTestRounds(ctx context.Context, ws, projectID string) ([]TestRoundsOfTask, error) {
	out, err := s.tasksWithTestCases(ctx, ws, projectID)
	if err != nil {
		return nil, apperr.Wrap(err, "task.errors.list_workspace_test_cases")
	}
	index := make(map[string]int, len(out))
	for i := range out {
		index[out[i].TaskID] = i
	}
	rr, err := s.db.QueryContext(ctx, s.rb(`SELECT r.task_id, r.round,
			COUNT(*) FILTER (WHERE r.verdict = 'pass'), COUNT(*) FILTER (WHERE r.verdict = 'fail'),
			COUNT(*) FILTER (WHERE r.verdict = 'blocked'), COUNT(*) FILTER (WHERE r.verdict = 'waived'), MAX(r.ran_at)
		FROM test_case_runs r JOIN tasks t ON t.id = r.task_id WHERE `+projectTaskFilter+`
		GROUP BY r.task_id, r.round ORDER BY r.task_id, r.round`), ws, projectID)
	if err != nil {
		return nil, apperr.Wrap(err, "task.errors.list_workspace_test_cases")
	}
	defer rr.Close()
	for rr.Next() {
		var taskID string
		var r TestRound
		if err = rr.Scan(&taskID, &r.Round, &r.Pass, &r.Fail, &r.Blocked, &r.Waived, &r.At); err != nil {
			return nil, apperr.Wrap(err, "task.errors.list_workspace_test_cases")
		}
		r.At, r.Kind = r.At.UTC(), roundKind(r)
		if i, ok := index[taskID]; ok {
			out[i].Rounds = append(out[i].Rounds, r)
		}
	}
	return out, rr.Err()
}

// tasksWithTestCases: the newest 100 tasks of the project that have test cases, with no rounds yet.
func (s *Store) tasksWithTestCases(ctx context.Context, ws, projectID string) ([]TestRoundsOfTask, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT t.id, t.board_id, t.title, t.stage, t.updated_at,
			(SELECT COUNT(*) FROM test_cases c WHERE c.task_id = t.id),
			(SELECT COUNT(DISTINCT r.test_case_id) FROM test_case_runs r WHERE r.task_id = t.id)
		FROM tasks t WHERE `+projectTaskFilter+` AND EXISTS (SELECT 1 FROM test_cases c WHERE c.task_id = t.id)
		ORDER BY t.updated_at DESC LIMIT 100`), ws, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []TestRoundsOfTask
	for rows.Next() {
		var tr TestRoundsOfTask
		if err := rows.Scan(&tr.TaskID, &tr.BoardID, &tr.Title, &tr.Stage, &tr.UpdatedAt, &tr.Cases, &tr.Ran); err != nil {
			return nil, err
		}
		tr.Rounds = []TestRound{}
		out = append(out, tr)
	}
	return out, rows.Err()
}

type FailingTestCase struct {
	TestCaseID string
	Key        string
	Title      string
	TaskID     string
	BoardID    string
	Stage      Stage
	Outcome    string
	Since      time.Time
	NeedKind   string
	History    []string
}

// ProjectFailingTestCases: test cases failing or blocked, newest first; the caller drops tasks in a
// terminal stage.
func (s *Store) ProjectFailingTestCases(ctx context.Context, ws, projectID string, limit int) ([]FailingTestCase, error) {
	out, err := s.failingTestCases(ctx, ws, projectID, limit)
	if err != nil {
		return nil, apperr.Wrap(err, "task.errors.list_workspace_test_cases")
	}
	for i := range out {
		if err := s.fillFailingHistory(ctx, &out[i]); err != nil {
			return nil, apperr.Wrap(err, "task.errors.list_workspace_test_cases")
		}
	}
	return out, nil
}

func (s *Store) failingTestCases(ctx context.Context, ws, projectID string, limit int) ([]FailingTestCase, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT c.id, c.key, c.title, t.id, t.board_id, t.stage, c.status
		FROM test_cases c JOIN tasks t ON t.id = c.task_id
		WHERE c.status IN ('fail', 'blocked') AND `+projectTaskFilter+` ORDER BY c.updated_at DESC LIMIT ?`),
		ws, projectID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []FailingTestCase
	for rows.Next() {
		var f FailingTestCase
		if err := rows.Scan(&f.TestCaseID, &f.Key, &f.Title, &f.TaskID, &f.BoardID, &f.Stage, &f.Outcome); err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// fillFailingHistory reads the case's last ten runs: History oldest first, Since and NeedKind from the
// streak of runs that share the current outcome.
func (s *Store) fillFailingHistory(ctx context.Context, f *FailingTestCase) error {
	hr, err := s.db.QueryContext(ctx, s.rb(`SELECT verdict, ran_at, needs FROM test_case_runs WHERE test_case_id = ?
		ORDER BY ran_at DESC LIMIT 10`), f.TestCaseID)
	if err != nil {
		return err
	}
	defer hr.Close()
	streak := true
	var verdicts []string
	for hr.Next() {
		var v, needs string
		var at time.Time
		if err := hr.Scan(&v, &at, &needs); err != nil {
			return err
		}
		verdicts = append(verdicts, v)
		streak = streak && v == f.Outcome
		if !streak {
			continue
		}
		f.Since = at.UTC()
		if f.NeedKind == "" && v == "blocked" {
			f.NeedKind = firstNeedKind(needs)
		}
	}
	if err := hr.Err(); err != nil {
		return err
	}
	f.History = make([]string, len(verdicts))
	for j := range verdicts {
		f.History[len(verdicts)-1-j] = verdicts[j]
	}
	return nil
}

// firstNeedKind: the kind of the first need in a run's needs JSON, "" when there is none or it does not
// parse.
func firstNeedKind(needs string) string {
	var ns []Need
	if json.Unmarshal([]byte(needs), &ns) != nil || len(ns) == 0 {
		return ""
	}
	return ns[0].Kind
}

type AccountNeedTask struct {
	ID      string
	BoardID string
	Title   string
}

type AccountNeed struct {
	Label   string
	Kind    string
	Times   int
	LastAt  time.Time
	Tasks   []AccountNeedTask
	Secrets []string
}

// add counts one more blocked run that needed this account.
func (a *AccountNeed) add(n *Need, at time.Time, tk AccountNeedTask) {
	a.Times++
	if at.After(a.LastAt) {
		a.LastAt = at.UTC()
	}
	seen := false
	for _, x := range a.Tasks {
		seen = seen || x.ID == tk.ID
	}
	if !seen {
		a.Tasks = append(a.Tasks, tk)
	}
	for _, sec := range n.Secrets {
		if name := strings.TrimSpace(sec.Name); name != "" && !containsString(a.Secrets, name) {
			a.Secrets = append(a.Secrets, name)
		}
	}
}

// ProjectAccountNeeds groups the account needs of blocked runs by their label.
func (s *Store) ProjectAccountNeeds(ctx context.Context, ws, projectID string) ([]AccountNeed, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT r.needs, r.ran_at, t.id, t.board_id, t.title
		FROM test_case_runs r JOIN tasks t ON t.id = r.task_id
		WHERE r.verdict = 'blocked' AND r.needs <> '[]' AND `+projectTaskFilter+` ORDER BY r.ran_at`), ws, projectID)
	if err != nil {
		return nil, apperr.Wrap(err, "task.errors.list_workspace_test_cases")
	}
	defer rows.Close()
	byLabel := map[string]*AccountNeed{}
	var order []string
	for rows.Next() {
		var needs string
		var at time.Time
		var tk AccountNeedTask
		if err = rows.Scan(&needs, &at, &tk.ID, &tk.BoardID, &tk.Title); err != nil {
			return nil, apperr.Wrap(err, "task.errors.list_workspace_test_cases")
		}
		var ns []Need
		if json.Unmarshal([]byte(needs), &ns) != nil {
			continue
		}
		for i := range ns {
			if ns[i].Kind != "account" && ns[i].Kind != "third_party_account" {
				continue
			}
			key := strings.ToLower(strings.TrimSpace(ns[i].Label))
			a := byLabel[key]
			if a == nil {
				a = &AccountNeed{Label: strings.TrimSpace(ns[i].Label), Kind: ns[i].Kind, Tasks: []AccountNeedTask{}, Secrets: []string{}}
				byLabel[key] = a
				order = append(order, key)
			}
			a.add(&ns[i], at, tk)
		}
	}
	if err = rows.Err(); err != nil {
		return nil, apperr.Wrap(err, "task.errors.list_workspace_test_cases")
	}
	out := make([]AccountNeed, 0, len(order))
	for _, k := range order {
		out = append(out, *byLabel[k])
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Times != out[j].Times {
			return out[i].Times > out[j].Times
		}
		return out[i].LastAt.After(out[j].LastAt)
	})
	return out, nil
}

// SharedTestProjects: other projects that share tasks with test cases with this one, most first.
func (s *Store) SharedTestProjects(ctx context.Context, ws, projectID string, limit int) (map[string]int, []string, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT tp.project_id, COUNT(DISTINCT t.id) FROM tasks t
		JOIN task_projects tp ON tp.task_id = t.id
		WHERE `+projectTaskFilter+` AND tp.project_id <> ? AND EXISTS (SELECT 1 FROM test_cases c WHERE c.task_id = t.id)
		GROUP BY tp.project_id ORDER BY COUNT(DISTINCT t.id) DESC, tp.project_id LIMIT ?`), ws, projectID, projectID, limit)
	if err != nil {
		return nil, nil, apperr.Wrap(err, "task.errors.list_workspace_test_cases")
	}
	defer rows.Close()
	counts := map[string]int{}
	var order []string
	for rows.Next() {
		var p string
		var n int
		if err = rows.Scan(&p, &n); err != nil {
			return nil, nil, apperr.Wrap(err, "task.errors.list_workspace_test_cases")
		}
		counts[p] = n
		order = append(order, p)
	}
	return counts, order, rows.Err()
}

// ProjectsWithTaskTests: projects of the workspace with at least one task test case.
func (s *Store) ProjectsWithTaskTests(ctx context.Context, ws string) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT DISTINCT tp.project_id FROM task_projects tp
		JOIN tasks t ON t.id = tp.task_id
		WHERE t.workspace_id = ? AND t.archived_at IS NULL AND EXISTS (SELECT 1 FROM test_cases c WHERE c.task_id = t.id)`), ws)
	if err != nil {
		return nil, apperr.Wrap(err, "task.errors.list_workspace_test_cases")
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var p string
		if err = rows.Scan(&p); err != nil {
			return nil, apperr.Wrap(err, "task.errors.list_workspace_test_cases")
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func containsString(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}
