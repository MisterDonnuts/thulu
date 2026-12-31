package assistant

import (
	"context"
	"database/sql"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

const (
	GoalOpen    = "open"
	GoalDone    = "done"
	GoalDropped = "dropped"

	maxGoalTitle   = 200
	MaxPlan        = 12000
	maxGoalSummary = 4000
	MaxOpenGoals   = 20
)

var ErrGoalNotFound error = apperr.NotFound("assistant.errors.goal_not_found")

type Goal struct {
	ID          string     `json:"id"`
	WorkspaceID string     `json:"workspace_id"`
	Title       string     `json:"title"`
	Plan        string     `json:"plan"`
	BoardID     string     `json:"board_id"`
	Status      string     `json:"status"`
	Summary     string     `json:"summary,omitempty"`
	TaskIDs     []string   `json:"task_ids"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
	ClosedAt    *time.Time `json:"closed_at,omitempty"`
}

type GoalPatch struct {
	Title   *string `json:"title"`
	Plan    *string `json:"plan"`
	BoardID *string `json:"board_id"`
	Status  *string `json:"status"`
	Summary *string `json:"summary"`
}

func (g *Goal) check() error {
	g.Title = strings.TrimSpace(g.Title)
	switch {
	case g.Title == "" || len(g.Title) > maxGoalTitle:
		return apperr.Invalid("assistant.errors.goal_title", "max", maxGoalTitle)
	case len(g.Plan) > MaxPlan:
		return apperr.Invalid("assistant.errors.goal_plan", "max", MaxPlan)
	case len(g.Summary) > maxGoalSummary:
		return apperr.Invalid("assistant.errors.goal_summary", "max", maxGoalSummary)
	case g.Status != GoalOpen && g.Status != GoalDone && g.Status != GoalDropped:
		return apperr.Invalid("assistant.errors.goal_status", "status", g.Status)
	}
	return nil
}

func (s *Store) CreateGoal(ctx context.Context, g Goal) (*Goal, error) {
	now := time.Now().UTC()
	g.ID, g.Status, g.CreatedAt, g.UpdatedAt, g.TaskIDs = newID("goal-"), GoalOpen, now, now, []string{}
	if err := g.check(); err != nil {
		return nil, err
	}
	open, err := s.ListGoals(ctx, g.WorkspaceID, GoalOpen)
	if err != nil {
		return nil, err
	}
	if len(open) >= MaxOpenGoals {
		return nil, apperr.Conflict("assistant.errors.too_many_goals", "max", MaxOpenGoals)
	}
	if _, err := s.db.ExecContext(ctx, s.rb(
		`INSERT INTO assistant_goals (id, workspace_id, title, plan, board_id, status, summary, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
		g.ID, g.WorkspaceID, g.Title, g.Plan, g.BoardID, g.Status, g.Summary, now, now); err != nil {
		return nil, apperr.Wrap(err, "assistant.errors.put_goal")
	}
	return &g, nil
}

const goalCols = `id, workspace_id, title, plan, board_id, status, summary, created_at, updated_at, closed_at`

func (s *Store) ListGoals(ctx context.Context, workspaceID, status string) ([]Goal, error) {
	q, args := `SELECT `+goalCols+` FROM assistant_goals WHERE workspace_id = ?`, []any{workspaceID}
	if status != "" {
		q, args = q+` AND status = ?`, append(args, status)
	}
	return s.goals(ctx, q+` ORDER BY (status = 'open') DESC, created_at DESC LIMIT 50`, args...)
}

func (s *Store) GetGoal(ctx context.Context, workspaceID, id string) (*Goal, error) {
	out, err := s.goals(ctx, `SELECT `+goalCols+` FROM assistant_goals WHERE workspace_id = ? AND id = ?`, workspaceID, id)
	if err != nil {
		return nil, err
	}
	if len(out) == 0 {
		return nil, ErrGoalNotFound
	}
	return &out[0], nil
}

func (s *Store) goals(ctx context.Context, q string, args ...any) ([]Goal, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(q), args...)
	if err != nil {
		return nil, apperr.Wrap(err, "assistant.errors.list_goals")
	}
	defer rows.Close()
	out := []Goal{}
	for rows.Next() {
		g := Goal{TaskIDs: []string{}}
		var closed sql.NullTime
		if err = rows.Scan(&g.ID, &g.WorkspaceID, &g.Title, &g.Plan, &g.BoardID, &g.Status, &g.Summary,
			&g.CreatedAt, &g.UpdatedAt, &closed); err != nil {
			return nil, apperr.Wrap(err, "assistant.errors.list_goals")
		}
		g.ClosedAt = timePtr(closed)
		out = append(out, g)
	}
	if err = rows.Err(); err != nil {
		return nil, apperr.Wrap(err, "assistant.errors.list_goals")
	}
	for i := range out {
		if out[i].TaskIDs, err = s.goalTaskIDs(ctx, out[i].ID); err != nil {
			return nil, apperr.Wrap(err, "assistant.errors.list_goals")
		}
	}
	return out, nil
}

func (s *Store) goalTaskIDs(ctx context.Context, goalID string) ([]string, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(
		`SELECT task_id FROM assistant_goal_tasks WHERE goal_id = ? ORDER BY created_at, task_id`), goalID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

func (s *Store) UpdateGoal(ctx context.Context, workspaceID, id string, p GoalPatch) (*Goal, error) {
	g, err := s.GetGoal(ctx, workspaceID, id)
	if err != nil {
		return nil, err
	}
	for _, f := range []struct{ dst, src *string }{
		{&g.Title, p.Title}, {&g.Plan, p.Plan}, {&g.BoardID, p.BoardID}, {&g.Status, p.Status}, {&g.Summary, p.Summary},
	} {
		if f.src != nil {
			*f.dst = *f.src
		}
	}
	err = g.check()
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	g.UpdatedAt = now
	switch {
	case g.Status == GoalOpen:
		g.ClosedAt = nil
	case g.ClosedAt == nil:
		g.ClosedAt = &now
	}
	_, err = s.db.ExecContext(ctx, s.rb(
		`UPDATE assistant_goals SET title = ?, plan = ?, board_id = ?, status = ?, summary = ?, updated_at = ?, closed_at = ?
		  WHERE workspace_id = ? AND id = ?`),
		g.Title, g.Plan, g.BoardID, g.Status, g.Summary, now, g.ClosedAt, workspaceID, id)
	return g, apperr.Wrap(err, "assistant.errors.put_goal")
}

func (s *Store) LinkGoalTasks(ctx context.Context, goalID string, taskIDs ...string) error {
	for _, id := range taskIDs {
		if _, err := s.db.ExecContext(ctx, s.rb(
			`INSERT INTO assistant_goal_tasks (goal_id, task_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`),
			goalID, id, time.Now().UTC()); err != nil {
			return apperr.Wrap(err, "assistant.errors.put_goal")
		}
	}
	return nil
}

func (s *Store) OpenGoalOnBoard(ctx context.Context, workspaceID, boardID string) (*Goal, error) {
	open, err := s.ListGoals(ctx, workspaceID, GoalOpen)
	if err != nil {
		return nil, err
	}
	var found *Goal
	for i := range open {
		if open[i].BoardID != boardID {
			continue
		}
		if found != nil {
			return nil, nil
		}
		found = &open[i]
	}
	return found, nil
}
