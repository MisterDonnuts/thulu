package api

import (
	"context"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/project"
	"github.com/MisterDonnuts/thulu/internal/task"
)

// Pruebas landing and Resumen.

// testsTaskNameMax: runes of a title used as a task's name before it is cut with "…".
const testsTaskNameMax = 60

// testsTaskName is what Pruebas calls a task where it stands alone ("De SHOP-3039", a failing case's
// task, an account request): its key when the title starts with one, else its title, cut to a line.
// The short id is a last resort for a task without a title, which a person cannot recognize.
func testsTaskName(t *task.Task) string {
	if k := taskKeyPrefix.FindString(strings.TrimSpace(t.Title)); k != "" {
		return k
	}
	title := strings.Join(strings.Fields(t.Title), " ")
	if title == "" {
		return taskKeyOf(t)
	}
	if r := []rune(title); len(r) > testsTaskNameMax {
		return strings.TrimRight(string(r[:testsTaskNameMax-1]), " ") + "…"
	}
	return title
}

// testsTaskNameOf looks the task up; "" when it is gone.
func (s *Server) testsTaskNameOf(ctx context.Context, taskID string) string {
	if s.taskStore == nil || taskID == "" {
		return ""
	}
	t, err := s.taskStore.GetRow(ctx, taskID)
	if err != nil || t == nil {
		return ""
	}
	return testsTaskName(t)
}

type testsNotice struct {
	Kind    string         `json:"kind"`
	Args    map[string]any `json:"args"`
	HrefTab string         `json:"href_tab"`
}

type sharedProject struct {
	ProjectID string `json:"project_id"`
	Name      string `json:"name"`
	Tasks     int    `json:"tasks"`
}

type testsProjectEntry struct {
	ID                 string          `json:"id"`
	Name               string          `json:"name"`
	TasksWithTests     int             `json:"tasks_with_tests"`
	LibraryCases       int             `json:"library_cases"`
	LibraryPassing     int             `json:"library_passing"`
	TaskCases          int             `json:"task_cases"`
	TaskCasesWithVideo int             `json:"task_cases_with_video"`
	BlockedRuns        int             `json:"blocked_runs"`
	CandidatesPending  int             `json:"candidates_pending"`
	Collections        int             `json:"collections"`
	Shared             []sharedProject `json:"shared"`
	Attention          []testsNotice   `json:"attention"`
	Score              int             `json:"score"`
}

// testsProject resolves {project}: a project of the caller's workspace, or "none" for cases and
// collections without one.
func (s *Server) testsProject(w http.ResponseWriter, r *http.Request) (string, string, bool) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return "", "", false
	}
	id := r.PathValue("project")
	if id == evidence.ProjectNone {
		return ws, "", true
	}
	if s.projectStore == nil {
		writeErrKey(w, r, http.StatusNotFound, "api.evidence.errors.project_not_found", "id", id)
		return "", "", false
	}
	p, ok := s.projectForCaller(w, r, id)
	if !ok {
		return "", "", false
	}
	if p.WorkspaceID != "" && p.WorkspaceID != ws {
		writeErrKey(w, r, http.StatusNotFound, "api.evidence.errors.project_not_found", "id", id)
		return "", "", false
	}
	return ws, p.ID, true
}

func (s *Server) isTerminal(boardID string, stage task.Stage) (bool, string) {
	if s.boards == nil {
		return false, string(stage)
	}
	info, ok := s.stagesFor(&task.Task{BoardID: boardID, Stage: stage}).Get(stage)
	if !ok {
		return false, string(stage)
	}
	return info.Terminal, info.Label
}

func (s *Server) handleTestsProjects(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	projects, err := s.workspaceProjects(ctx, ws)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	lib, err := s.evidenceStore.ProjectLibraryStats(ctx, ws)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	withTasks, err := s.projectsWithTaskTests(ctx, ws)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	names := map[string]string{}
	for i := range projects {
		names[projects[i].ID] = projects[i].Name
	}
	out := []testsProjectEntry{}
	since := time.Now().Add(-30 * 24 * time.Hour)
	for i := range projects {
		p := &projects[i]
		st := lib[p.ID]
		if (st == nil || st.LibraryCases == 0) && !withTasks[p.ID] {
			continue
		}
		e, eerr := s.testsProjectEntry(ctx, ws, p, st, withTasks[p.ID], names, since)
		if eerr != nil {
			writeEvidenceErr(w, r, eerr)
			return
		}
		out = append(out, e)
	}
	sort.SliceStable(out, func(a, b int) bool {
		if out[a].Score != out[b].Score {
			return out[a].Score > out[b].Score
		}
		return strings.ToLower(out[a].Name) < strings.ToLower(out[b].Name)
	})
	unassigned := map[string]int{"library_cases": 0, "collections": 0}
	if st := lib[""]; st != nil {
		unassigned["library_cases"], unassigned["collections"] = st.LibraryCases, st.Collections
	}
	writeJSON(w, http.StatusOK, map[string]any{"projects": out, "unassigned": unassigned})
}

func (s *Server) workspaceProjects(ctx context.Context, ws string) ([]project.Project, error) {
	if s.projectStore == nil {
		return nil, nil
	}
	return s.projectStore.ListByWorkspace(ctx, ws)
}

func (s *Server) projectsWithTaskTests(ctx context.Context, ws string) (map[string]bool, error) {
	withTasks := map[string]bool{}
	if s.taskStore == nil {
		return withTasks, nil
	}
	ids, err := s.taskStore.ProjectsWithTaskTests(ctx, ws)
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		withTasks[id] = true
	}
	return withTasks, nil
}

// testsProjectEntry builds a project's card; st nil means no library yet.
func (s *Server) testsProjectEntry(ctx context.Context, ws string, p *project.Project, st *evidence.ProjectLibraryStats,
	withTasks bool, names map[string]string, since time.Time) (testsProjectEntry, error) {
	if st == nil {
		st = &evidence.ProjectLibraryStats{}
	}
	e := testsProjectEntry{ID: p.ID, Name: p.Name, LibraryCases: st.LibraryCases, LibraryPassing: st.LibraryPassing,
		CandidatesPending: st.CandidatesPending, Collections: st.Collections, Shared: []sharedProject{},
		Attention: []testsNotice{}}
	closedUntested := 0
	if s.taskStore != nil && withTasks {
		var err error
		if closedUntested, err = s.fillProjectTaskSide(ctx, ws, &e, names, since); err != nil {
			return e, err
		}
	}
	e.Attention = projectAttention(st, closedUntested)
	e.Score = st.Failing*100 + st.CandidatesPending*10 + closedUntested*10 + st.Flaky*5 + e.BlockedRuns
	return e, nil
}

// fillProjectTaskSide sets the entry's task-side numbers and the projects it shares tasks with; it
// returns how many closed tasks were never tested.
func (s *Server) fillProjectTaskSide(ctx context.Context, ws string, e *testsProjectEntry, names map[string]string,
	since time.Time) (int, error) {
	ts, err := s.taskStore.ProjectTestStats(ctx, ws, e.ID, since)
	if err != nil {
		return 0, err
	}
	e.TasksWithTests, e.TaskCases, e.TaskCasesWithVideo, e.BlockedRuns = ts.TasksWithTests, ts.Cases, ts.PassedWithVideo, ts.BlockedRuns
	counts, order, err := s.taskStore.SharedTestProjects(ctx, ws, e.ID, 3)
	if err != nil {
		return 0, err
	}
	for _, id := range order {
		if names[id] != "" {
			e.Shared = append(e.Shared, sharedProject{ProjectID: id, Name: names[id], Tasks: counts[id]})
		}
	}
	return s.closedUntested(ctx, ws, e.ID)
}

func projectAttention(st *evidence.ProjectLibraryStats, closedUntested int) []testsNotice {
	out := []testsNotice{}
	if f := st.FailingFirst; f != nil {
		out = append(out, testsNotice{Kind: "case_failing",
			Args: map[string]any{"key": f.Key, "env": f.Environment.Label}, HrefTab: "resumen"})
	}
	if st.CandidatesPending > 0 {
		out = append(out, testsNotice{Kind: "candidates",
			Args: map[string]any{"count": st.CandidatesPending}, HrefTab: "revisar"})
	}
	if st.Flaky > 0 {
		out = append(out, testsNotice{Kind: "flaky", Args: map[string]any{"count": st.Flaky}, HrefTab: "resumen"})
	}
	if closedUntested > 0 {
		out = append(out, testsNotice{Kind: "closed_untested",
			Args: map[string]any{"count": closedUntested}, HrefTab: "resumen"})
	}
	return out
}

// closedUntested counts tasks in a terminal stage with test cases and no run.
func (s *Server) closedUntested(ctx context.Context, ws, projectID string) (int, error) {
	rows, err := s.taskStore.ProjectTestRounds(ctx, ws, projectID)
	if err != nil {
		return 0, err
	}
	n := 0
	for i := range rows {
		if terminal, _ := s.isTerminal(rows[i].BoardID, rows[i].Stage); terminal && rows[i].Ran == 0 {
			n++
		}
	}
	return n, nil
}

type tasksRoundsRow struct {
	TaskID        string           `json:"task_id"`
	BoardID       string           `json:"board_id"`
	TaskKey       string           `json:"task_key"`
	Title         string           `json:"title"`
	Stage         string           `json:"stage"`
	StageLabel    string           `json:"stage_label"`
	Terminal      bool             `json:"terminal"`
	Rounds        []task.TestRound `json:"rounds"`
	UntestedCases int              `json:"untested_cases"`
}

type tasksFailing struct {
	TestCaseID string   `json:"test_case_id"`
	Key        string   `json:"key"`
	Title      string   `json:"title"`
	TaskID     string   `json:"task_id"`
	BoardID    string   `json:"board_id"`
	TaskKey    string   `json:"task_key"`
	Outcome    string   `json:"outcome"`
	Since      string   `json:"since"`
	NeedKind   string   `json:"need_kind"`
	History    []string `json:"history"`
}

type kindCount struct {
	Kind  string `json:"kind"`
	Count int    `json:"count"`
}

type tasksSummary struct {
	Cases           int              `json:"cases"`
	PassedWithVideo int              `json:"passed_with_video"`
	Waived          int              `json:"waived"`
	Rounds          map[string]int   `json:"rounds"`
	Blocked         map[string]any   `json:"blocked"`
	Runs            map[string]int   `json:"runs"`
	Rows            []tasksRoundsRow `json:"rows"`
	Failing         []tasksFailing   `json:"failing"`
	stopped         int
}

func (s *Server) tasksSummary(ctx context.Context, ws, projectID string) (*tasksSummary, error) {
	out := &tasksSummary{Rows: []tasksRoundsRow{}, Failing: []tasksFailing{},
		Rounds:  map[string]int{"total": 0, "with_fail": 0, "tasks": 0},
		Runs:    map[string]int{"total": 0, "with_video": 0, "tasks": 0},
		Blocked: map[string]any{"total": 0, "by_kind": []kindCount{}}}
	if s.taskStore == nil || projectID == "" {
		return out, nil
	}
	st, err := s.taskStore.ProjectTestStats(ctx, ws, projectID, time.Now().Add(-30*24*time.Hour))
	if err != nil {
		return nil, err
	}
	out.Cases, out.PassedWithVideo, out.Waived, out.stopped = st.Cases, st.PassedWithVideo, st.Waived, st.Stopped30d
	out.Rounds = map[string]int{"total": st.Rounds, "with_fail": st.RoundsWithFail, "tasks": st.RoundTasks}
	out.Runs = map[string]int{"total": st.Runs, "with_video": st.RunsWithVideo, "tasks": st.RunTasks}
	out.Blocked = map[string]any{"total": st.BlockedRuns, "by_kind": blockedKinds(st.BlockedByKind)}
	rounds, err := s.taskStore.ProjectTestRounds(ctx, ws, projectID)
	if err != nil {
		return nil, err
	}
	for i := range rounds {
		if row, ok := s.tasksRoundsRow(&rounds[i]); ok {
			out.Rows = append(out.Rows, row)
		}
	}
	failing, err := s.taskStore.ProjectFailingTestCases(ctx, ws, projectID, 50)
	if err != nil {
		return nil, err
	}
	out.Failing = s.openFailing(ctx, failing, 20)
	return out, nil
}

// blockedKinds: blocked run counts per need kind, most first.
func blockedKinds(byKind map[string]int) []kindCount {
	kinds := make([]kindCount, 0, len(byKind))
	for k, n := range byKind {
		kinds = append(kinds, kindCount{k, n})
	}
	sort.SliceStable(kinds, func(a, b int) bool {
		if kinds[a].Count != kinds[b].Count {
			return kinds[a].Count > kinds[b].Count
		}
		return kinds[a].Kind < kinds[b].Kind
	})
	return kinds
}

// tasksRoundsRow: a task's row in the rounds table; false when it has no rounds and nothing untested.
func (s *Server) tasksRoundsRow(tr *task.TestRoundsOfTask) (tasksRoundsRow, bool) {
	terminal, label := s.isTerminal(tr.BoardID, tr.Stage)
	row := tasksRoundsRow{TaskID: tr.TaskID, BoardID: tr.BoardID, TaskKey: taskKeyOf(&task.Task{ID: tr.TaskID, Title: tr.Title}),
		Title: tr.Title, Stage: string(tr.Stage), StageLabel: label, Terminal: terminal, Rounds: tr.Rounds}
	if terminal && tr.Ran == 0 {
		row.UntestedCases = tr.Cases
	}
	return row, len(row.Rounds) > 0 || row.UntestedCases > 0
}

// openFailing: the failing test cases of tasks not in a terminal stage, at most maxRows.
func (s *Server) openFailing(ctx context.Context, failing []task.FailingTestCase, maxRows int) []tasksFailing {
	out := []tasksFailing{}
	keys := map[string]string{}
	for i := range failing {
		f := &failing[i]
		if terminal, _ := s.isTerminal(f.BoardID, f.Stage); terminal {
			continue
		}
		if _, ok := keys[f.TaskID]; !ok {
			keys[f.TaskID] = s.testsTaskNameOf(ctx, f.TaskID)
		}
		tf := tasksFailing{TestCaseID: f.TestCaseID, Key: f.Key, Title: f.Title, TaskID: f.TaskID, BoardID: f.BoardID,
			TaskKey: keys[f.TaskID], Outcome: f.Outcome, NeedKind: f.NeedKind, History: f.History}
		if tf.History == nil {
			tf.History = []string{}
		}
		if !f.Since.IsZero() {
			tf.Since = f.Since.UTC().Format(time.RFC3339)
		}
		out = append(out, tf)
		if len(out) == maxRows {
			break
		}
	}
	return out
}

func (s *Server) handleTestsSummary(w http.ResponseWriter, r *http.Request) {
	ws, projectID, ok := s.testsProject(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	tasks, err := s.tasksSummary(ctx, ws, projectID)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	stats, err := s.evidenceStore.ProjectLibraryStats(ctx, ws)
	if err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	st := stats[projectID]
	if st == nil {
		st = &evidence.ProjectLibraryStats{}
	}
	out := map[string]any{"mode": "tasks", "library": nil, "tasks": tasks}
	todo := []testsNotice{}
	var library *evidence.LibrarySummary
	if st.LibraryCases > 0 {
		if library, err = s.evidenceStore.LibrarySummary(ctx, ws, projectID, time.Now()); err != nil {
			writeEvidenceErr(w, r, err)
			return
		}
		library.Breaks.Stopped = tasks.stopped
		out["mode"], out["library"] = "library", library
		for _, f := range library.Critical.Missing {
			todo = append(todo, testsNotice{Kind: "critical_feature_without_cases",
				Args: map[string]any{"feature": f.Name, "feature_id": f.ID}, HrefTab: "biblioteca"})
		}
	}
	for i := range tasks.Rows {
		if row := &tasks.Rows[i]; row.UntestedCases > 0 {
			name := testsTaskName(&task.Task{ID: row.TaskID, Title: row.Title})
			todo = append(todo, testsNotice{Kind: "task_closed_untested", Args: map[string]any{"task_key": name,
				"task_id": row.TaskID, "board_id": row.BoardID, "cases": row.UntestedCases}, HrefTab: "tarea"})
		}
	}
	if st.CandidatesPending > 0 {
		groups, _, gerr := s.evidenceStore.ListCandidates(ctx, ws, projectID, evidence.CandidatePending, time.Time{})
		if gerr != nil {
			writeEvidenceErr(w, r, gerr)
			return
		}
		var keys []string
		for _, g := range groups {
			if k := s.testsTaskNameOf(ctx, g.TaskID); k != "" {
				keys = append(keys, k)
			}
		}
		todo = append(todo, testsNotice{Kind: "candidates_pending",
			Args: map[string]any{"count": st.CandidatesPending, "tasks": strings.Join(keys, ", ")}, HrefTab: "revisar"})
	}
	out["todo"] = todo
	writeJSON(w, http.StatusOK, out)
}
