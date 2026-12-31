package api

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/assistant"
	"github.com/MisterDonnuts/thulu/internal/audit"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/task"
)

type goalTaskView struct {
	ID       string         `json:"id"`
	Title    string         `json:"title"`
	BoardID  string         `json:"board_id"`
	Stage    string         `json:"stage"`
	Status   task.RunStatus `json:"status"`
	Done     bool           `json:"done"`
	EndedRun string         `json:"-"`
}

type goalView struct {
	assistant.Goal
	Tasks   []goalTaskView `json:"tasks"`
	Done    int            `json:"done"`
	Total   int            `json:"total"`
	Moving  int            `json:"moving"`
	Waiting int            `json:"waiting"`
}

func (g *goalView) state() string {
	parts := make([]string, 0, len(g.Tasks))
	for i := range g.Tasks {
		parts = append(parts, g.Tasks[i].ID+"@"+g.Tasks[i].Stage)
	}
	slices.Sort(parts)
	return strings.Join(parts, ",")
}

func goalTaskMoving(t *task.Task) bool {
	return t.Status == task.StatusRunning || t.Status == task.StatusQueued
}

func goalTaskWaiting(t *task.Task) bool {
	return t.Status.NeedsPerson() || t.PendingApprovals > 0 || t.OpenQuestions > 0
}

func endedRun(t *task.Task) string {
	if t.Status != task.StatusIdle || goalTaskWaiting(t) || !task.RanInStage(t.CurrentInstance, t.Stage) {
		return ""
	}
	return t.CurrentInstance
}

func (s *Server) goalViews(ctx context.Context, goals []assistant.Goal) ([]goalView, error) {
	out := make([]goalView, 0, len(goals))
	for i := range goals {
		v := goalView{Goal: goals[i], Tasks: []goalTaskView{}}
		tasks, err := s.taskStore.ListTree(ctx, v.WorkspaceID, v.TaskIDs)
		if err != nil {
			return nil, err
		}
		for j := range tasks {
			t := &tasks[j]
			info, _ := s.stagesFor(t).Get(t.Stage)
			tv := goalTaskView{
				ID: t.ID, Title: t.Title, BoardID: t.BoardID, Stage: string(t.Stage), Status: t.Status,
				Done: info.Terminal || t.ArchivedAt != nil,
			}
			v.Total++
			switch {
			case tv.Done:
				v.Done++
			case goalTaskMoving(t):
				v.Moving++
			case goalTaskWaiting(t):
				v.Waiting++
			default:
				tv.EndedRun = endedRun(t)
			}
			v.Tasks = append(v.Tasks, tv)
		}
		out = append(out, v)
	}
	return out, nil
}

func (s *Server) openGoals(ctx context.Context, workspaceID string) ([]goalView, error) {
	goals, err := s.assistantStore.ListGoals(ctx, workspaceID, assistant.GoalOpen)
	if err != nil {
		return nil, err
	}
	return s.goalViews(ctx, goals)
}

func (s *Server) noteGoalProgress(ctx context.Context, t *task.Task) {
	s.noteGoalEvent(ctx, t, assistantEventGoalTask)
}

func (s *Server) noteGoalRunEnded(ctx context.Context, t *task.Task) {
	if t != nil && endedRun(t) != "" {
		s.noteGoalEvent(ctx, t, assistantEventGoalRun)
	}
}

func (s *Server) noteGoalEvent(ctx context.Context, t *task.Task, kind string) {
	if s.assistantStore == nil || t == nil || t.WorkspaceID == "" {
		return
	}
	goals, err := s.openGoals(ctx, t.WorkspaceID)
	if err != nil {
		logx.Warn(err, "api.assistant.log.goal_progress", "task", t.ID)
		return
	}
	for i := range goals {
		if j := slices.IndexFunc(goals[i].Tasks, func(gt goalTaskView) bool { return gt.ID == t.ID }); j >= 0 {
			if kind == assistantEventGoalTask && goals[i].Tasks[j].Done && !auth.APIKeyRunScope(ctx).IsAssistant() {
				kind = assistantEventGoalDone
			}
			s.noteAssistantEvent(ctx, t, kind,
				fmt.Sprintf("%s · %s (%d/%d)", t.Stage, goals[i].Title, goals[i].Done, goals[i].Total))
			return
		}
	}
}

func (s *Server) linkGoalTask(r *http.Request, t *task.Task, goalID string) {
	if s.assistantStore == nil || !auth.APIKeyRunScope(r.Context()).IsAssistant() {
		return
	}
	if goalID == "" {
		g, err := s.assistantStore.OpenGoalOnBoard(r.Context(), t.WorkspaceID, t.BoardID)
		logx.Warn(err, "api.assistant.log.link_goal", "task", t.ID)
		if g == nil {
			return
		}
		goalID = g.ID
	}
	logx.Warn(s.assistantStore.LinkGoalTasks(r.Context(), goalID, t.ID), "api.assistant.log.link_goal", "task", t.ID)
}

func (s *Server) goalForNewTask(r *http.Request, goalID string) error {
	if goalID == "" {
		return nil
	}
	if s.assistantStore == nil || !auth.APIKeyRunScope(r.Context()).IsAssistant() {
		return apperr.Forbidden("api.assistant.errors.assistant_only")
	}
	_, err := s.assistantStore.GetGoal(r.Context(), auth.APIKeyWorkspace(r.Context()), goalID)
	return err
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func (s *Server) handleListGoals(w http.ResponseWriter, r *http.Request) {
	if !s.assistantReady(w, r) {
		return
	}
	wid, ok := s.targetWorkspace(w, r)
	if !ok {
		return
	}
	goals, err := s.assistantStore.ListGoals(r.Context(), wid, r.URL.Query().Get("status"))
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	views, err := s.goalViews(r.Context(), goals)
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	writeJSON(w, http.StatusOK, views)
}

type goalBody struct {
	assistant.GoalPatch
	AddTaskIDs []string `json:"add_task_ids"`
}

func (s *Server) handleCreateGoal(w http.ResponseWriter, r *http.Request) {
	_, cfg, ok := s.assistantCaller(w, r)
	if !ok {
		return
	}
	var body goalBody
	if !decodeBody(w, r, &body) || !s.goalBodyOK(w, r, cfg.WorkspaceID, &body) {
		return
	}
	g, err := s.assistantStore.CreateGoal(r.Context(), assistant.Goal{
		WorkspaceID: cfg.WorkspaceID, Title: deref(body.Title), Plan: deref(body.Plan), BoardID: deref(body.BoardID),
	})
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	s.emit(r, audit.KindAssistantGoal, "", g.ID, "assistant_goal", i18n.Text("api.assistant.audit.goal_created", "title", g.Title), nil)
	s.answerGoal(w, r, g, body.AddTaskIDs, http.StatusCreated)
}

func (s *Server) handleUpdateGoal(w http.ResponseWriter, r *http.Request) {
	wid, ok := s.assistantOrAdmin(w, r)
	if !ok {
		return
	}
	var body goalBody
	if !decodeBody(w, r, &body) || !s.goalBodyOK(w, r, wid, &body) {
		return
	}
	g, err := s.assistantStore.UpdateGoal(r.Context(), wid, r.PathValue("goal"), body.GoalPatch)
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	if body.Status != nil {
		s.emit(r, audit.KindAssistantGoal, "", g.ID, "assistant_goal",
			i18n.Text("api.assistant.audit.goal_status", "title", g.Title, "status", g.Status), nil)
	}
	s.answerGoal(w, r, g, body.AddTaskIDs, http.StatusOK)
}

func (s *Server) goalBodyOK(w http.ResponseWriter, r *http.Request, workspaceID string, body *goalBody) bool {
	if board := deref(body.BoardID); board != "" && !s.boardVisibleToCaller(r, board) {
		writeErrKey(w, r, http.StatusBadRequest, "api.boards.errors.unknown_board", "board", board)
		return false
	}
	for _, id := range body.AddTaskIDs {
		if t, err := s.taskStore.GetRow(r.Context(), id); err != nil || t == nil || t.WorkspaceID != workspaceID {
			writeErrKey(w, r, http.StatusBadRequest, "api.assistant.errors.goal_task", "task", id)
			return false
		}
	}
	return true
}

func (s *Server) answerGoal(w http.ResponseWriter, r *http.Request, g *assistant.Goal, add []string, code int) {
	if err := s.assistantStore.LinkGoalTasks(r.Context(), g.ID, add...); err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	fresh, err := s.assistantStore.GetGoal(r.Context(), g.WorkspaceID, g.ID)
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	views, err := s.goalViews(r.Context(), []assistant.Goal{*fresh})
	if err != nil {
		writeError(w, r, apperr.Status(err), err)
		return
	}
	writeJSON(w, code, views[0])
}
