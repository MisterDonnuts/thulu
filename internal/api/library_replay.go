package api

import (
	"context"
	"net/http"
	"slices"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/task"
	"github.com/MisterDonnuts/thulu/internal/types"
)

const libraryReplayAuthor = "octopus"

func (s *Server) libraryReplayGate(ctx context.Context, t *task.Task, at *types.AgentType) bool {
	if !at.IsTester() || s.evidenceSvc == nil || len(t.ProjectIDs) == 0 || t.BranchName == "" {
		return false
	}
	cases, err := s.taskStore.ListTestCases(ctx, t.ID)
	if err != nil {
		logx.Warn(err, "api.tasks.log.library_replay_failed", "task", t.ID)
		return false
	}
	ids := casesToReplay(cases)
	if len(ids) == 0 {
		return false
	}
	projectID := t.ProjectIDs[0]
	env, err := s.evidenceStore.SandboxEnvironment(ctx, t.WorkspaceID, projectID)
	if err != nil {
		return false
	}
	if info := s.sandboxInfo(ctx, projectID, s.projectDefaultBranch(ctx, projectID), env.ID); info == nil || !info.Available {
		return false
	}
	b, err := s.evidenceSvc.QueueSandbox(ctx, t.WorkspaceID, libraryReplayAuthor, evidence.SandboxBatchSpec{
		ProjectID: projectID, Branch: t.BranchName, CaseIDs: ids, Trigger: evidence.TriggerLibraryReplay,
		TriggerRef: string(t.Stage), TaskID: t.ID})
	if err != nil || b.Total == 0 {
		logx.Warn(err, "api.tasks.log.library_replay_failed", "task", t.ID)
		return false
	}
	s.systemNote(ctx, t.ID, task.NoteOf("task.comments.library_replay_started", "count", b.Total))
	return true
}

func casesToReplay(cases []task.TestCase) []string {
	var ids []string
	for i := range cases {
		c := &cases[i]
		if c.FromLibrary() && !caseSettled(c) && !slices.Contains(ids, c.LibraryCaseID) {
			ids = append(ids, c.LibraryCaseID)
		}
	}
	return ids
}

func caseSettled(c *task.TestCase) bool {
	return c.Status == task.TestCasePass || c.Status == task.TestCaseWaived
}

func (s *Server) finishLibraryReplay(ctx context.Context, b *evidence.Batch) {
	t, err := s.taskStore.GetRow(ctx, b.TaskID)
	if err != nil || t == nil || s.taskDispatcher == nil {
		logx.Warn(err, "api.tasks.log.library_replay_failed", "task", b.TaskID)
		return
	}
	runs, err := s.evidenceStore.ListRuns(ctx, evidence.RunFilter{WorkspaceID: b.WorkspaceID, BatchID: b.ID})
	if err != nil {
		logx.Warn(err, "api.tasks.log.library_replay_failed", "task", t.ID)
		return
	}
	passed, failed := s.recordReplays(ctx, t, runs)
	stage := task.Stage(b.TriggerRef)
	cases, err := s.taskStore.ListTestCases(ctx, t.ID)
	if err == nil && allSettled(cases) {
		s.taskDispatcher.AdvanceHeld(ctx, t.ID, stage, task.NoteOf("task.comments.library_replay_all_passed", "count", passed))
		return
	}
	s.taskDispatcher.ReleaseHeld(ctx, t.ID, stage, task.NoteOf("task.comments.library_replay_tester",
		"passed", passed, "failed", failed))
}

func (s *Server) recordReplays(ctx context.Context, t *task.Task, runs []evidence.Run) (passed, failed int) {
	cases, err := s.taskStore.ListTestCases(ctx, t.ID)
	if err != nil {
		logx.Warn(err, "api.tasks.log.library_replay_failed", "task", t.ID)
		return 0, 0
	}
	heads := s.codeHeads(ctx, t)
	for i := range runs {
		verdict, observed, ok := replayVerdict(&runs[i])
		if !ok {
			continue
		}
		for j := range cases {
			c := &cases[j]
			if !c.FromLibrary() || c.LibraryCaseID != runs[i].CaseID {
				continue
			}
			_, _, err := s.taskStore.RecordTestCaseRun(ctx, t.ID, c.ID, task.TestCaseRun{Verdict: verdict,
				Observed: observed, Author: libraryReplayAuthor, Heads: heads, EvidenceRunID: runs[i].ID})
			if err != nil {
				logx.Warn(err, "api.tasks.log.library_replay_failed", "task", t.ID)
				continue
			}
			if verdict == task.TestCasePass {
				passed++
			} else {
				failed++
			}
		}
	}
	return passed, failed
}

func replayVerdict(r *evidence.Run) (verdict, observed string, ok bool) {
	switch r.Status {
	case evidence.RunPass:
		return task.TestCasePass, "", true
	case evidence.RunFail:
		return task.TestCaseFail, firstFailure(r), true
	}
	return "", "", false
}

func firstFailure(r *evidence.Run) string {
	for _, f := range r.Failures {
		var parts []string
		for _, p := range []string{f.Label, f.Error} {
			if p = strings.TrimSpace(p); p != "" {
				parts = append(parts, p)
			}
		}
		if len(parts) > 0 {
			return strings.Join(parts, ": ")
		}
	}
	return r.Error
}

func allSettled(cases []task.TestCase) bool {
	for i := range cases {
		if !caseSettled(&cases[i]) {
			return false
		}
	}
	return len(cases) > 0
}

func (s *Server) systemNote(ctx context.Context, taskID string, n task.Note) {
	_, err := s.taskStore.AddNote(ctx, taskID, "", task.SourceSystem, libraryReplayAuthor, n)
	logx.Warn(err, "api.tasks.log.library_replay_failed", "task", taskID)
}

func agentRunOn(r *http.Request, t *task.Task) bool {
	scope := auth.APIKeyRunScope(r.Context())
	return scope.TaskID == t.ID && scope.ChatID == "" && scope.Agent != ""
}

func (s *Server) writeBriefLibraryReplay(r *http.Request, b *strings.Builder, t *task.Task) {
	if !agentRunOn(r, t) {
		return
	}
	cases, err := s.taskStore.ListTestCases(r.Context(), t.ID)
	if err != nil {
		return
	}
	var lines []string
	for i := range cases {
		if run := lastReplay(&cases[i]); run != nil {
			lines = append(lines, i18n.Text("api.tasks.prompts.brief_library_replay_line",
				"key", cases[i].Key, "verdict", run.Verdict, "observed", run.Observed))
		}
	}
	if len(lines) > 0 {
		b.WriteString(i18n.Text("api.tasks.prompts.brief_library_replay", "cases", strings.Join(lines, "")))
	}
}

func lastReplay(c *task.TestCase) *task.TestCaseRun {
	if len(c.Runs) == 0 || c.Runs[0].EvidenceRunID == "" {
		return nil
	}
	return &c.Runs[0]
}

func (s *Server) writeBriefFlows(r *http.Request, b *strings.Builder, t *task.Task) {
	if !agentRunOn(r, t) {
		return
	}
	flows, err := s.taskFlows(r.Context(), t.WorkspaceID, t)
	if err != nil || len(flows) == 0 {
		return
	}
	lines := make([]string, len(flows))
	for i := range flows {
		lines[i] = flowLine(&flows[i])
	}
	b.WriteString(i18n.Text("api.tasks.prompts.brief_flows", "flows", strings.Join(lines, "")))
}

func flowLine(f *evidence.Flow) string {
	where := i18n.Text("api.tasks.prompts.brief_flow_anywhere")
	if f.StartPath != "" {
		where = i18n.Text("api.tasks.prompts.brief_flow_starts", "path", f.StartPath)
	}
	return i18n.Text("api.tasks.prompts.brief_flow_line", "name", f.Name, "params", strings.Join(f.Params, ", "),
		"description", f.Description, "where", where)
}
