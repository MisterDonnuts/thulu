package api

import (
	"context"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/task"
)

// The task key people say ("SHOP-3043") is the title's prefix when it has one; else the short id the
// web shows.
var taskKeyPrefix = regexp.MustCompile(`^[A-Z][A-Z0-9]{1,9}-\d+`)

func taskKeyOf(t *task.Task) string {
	if k := taskKeyPrefix.FindString(strings.TrimSpace(t.Title)); k != "" {
		return k
	}
	if len(t.ID) > 6 {
		return t.ID[:6]
	}
	return t.ID
}

func (s *Server) evidenceTaskRef(ctx context.Context, taskID string) (string, string) {
	if s.taskStore == nil || taskID == "" {
		return "", ""
	}
	t, err := s.taskStore.GetRow(ctx, taskID)
	if err != nil || t == nil {
		return "", ""
	}
	return taskKeyOf(t), t.BoardID
}

// kickCandidates generates a task's candidates off the request: both the merge and the move to Done
// call it. A later call adds only test cases the earlier ones did not see, and checks on main again
// those whose check could not run.
func (s *Server) kickCandidates(ctx context.Context, taskID string) {
	if s.evidenceStore == nil || s.taskStore == nil {
		return
	}
	bg := context.WithoutCancel(ctx)
	go func() {
		logx.Warn(s.generateCandidates(bg, taskID), "api.evidence.log.candidates_failed", "task", taskID)
	}()
}

func (s *Server) generateCandidates(ctx context.Context, taskID string) error {
	tx, err := s.evidenceStore.DB().BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err = tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtext($1))`, "evidence-cand:"+taskID); err != nil {
		return err
	}
	t, err := s.taskStore.GetRow(ctx, taskID)
	if err != nil || t == nil || len(t.ProjectIDs) == 0 || t.WorkspaceID == "" {
		return err
	}
	cases, err := s.taskStore.ListTestCases(ctx, taskID)
	if err != nil {
		return err
	}
	merged := len(s.unmergedProjects(ctx, t)) == 0
	var mergedAt *time.Time
	if merged {
		now := time.Now().UTC()
		mergedAt = &now
	}
	projectID := t.ProjectIDs[0]
	srcs := make([]evidence.CandidateSource, 0, len(cases))
	for i := range cases {
		tc := &cases[i]
		src := evidence.CandidateSource{WorkspaceID: t.WorkspaceID, ProjectID: projectID, TaskID: t.ID,
			TestCaseID: tc.ID, TestCaseKey: tc.Key, Title: tc.Title, Description: tc.Description, Steps: tc.Steps,
			Expected: tc.Expected, Priority: tc.Priority, Position: tc.Position, MergedAt: mergedAt}
		for j := range tc.Runs {
			r := &tc.Runs[j]
			src.Runs = append(src.Runs, evidence.SourceRun{Verdict: r.Verdict, RanAt: r.RanAt, HasTake: r.TakeAttachmentID != ""})
		}
		src.Take = s.taskTake(ctx, tc.Runs)
		srcs = append(srcs, src)
	}
	created, err := s.evidenceStore.UpsertCandidates(ctx, t.WorkspaceID, t.ID, srcs)
	if err != nil {
		return err
	}
	check, err := s.withUncheckedOnMain(ctx, t.WorkspaceID, t.ID, created)
	if err != nil || len(check) == 0 {
		return err
	}
	s.verifyOnMain(ctx, t, projectID, merged, check)
	return tx.Commit()
}

// withUncheckedOnMain adds to the new candidates the task's older ones still waiting for a decision
// whose main check did not run. Re-entering Done, or the merge after a move to Done, checks them again:
// the reason they carry may predate the merge, a Sandbox set up since, or a fix to how it is worded.
// A candidate appears once, and one with a main batch queued or a result is left alone.
func (s *Server) withUncheckedOnMain(ctx context.Context, ws, taskID string, created []evidence.Candidate) ([]evidence.Candidate, error) {
	ids, err := s.uncheckedOnMainIDs(ctx, ws, taskID)
	if err != nil {
		return nil, err
	}
	out := slices.Clone(created)
	for _, id := range ids {
		if slices.ContainsFunc(out, func(c evidence.Candidate) bool { return c.ID == id }) {
			continue
		}
		c, getErr := s.evidenceStore.GetCandidateRow(ctx, ws, id)
		if getErr != nil {
			return nil, getErr
		}
		out = append(out, *c)
	}
	return out, nil
}

func (s *Server) uncheckedOnMainIDs(ctx context.Context, ws, taskID string) ([]string, error) {
	rows, err := s.evidenceStore.DB().QueryContext(ctx, `SELECT id FROM evidence_candidates WHERE workspace_id = $1
		AND task_id = $2 AND state = $3 AND main_result = $4 AND case_id <> '' ORDER BY position, created_at, id`,
		ws, taskID, evidence.CandidatePending, evidence.MainNotRun)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// verifyOnMain runs candidates not yet checked twice on the project's Sandbox at the default branch.
func (s *Server) verifyOnMain(ctx context.Context, t *task.Task, projectID string, merged bool, cands []evidence.Candidate) {
	var ids, caseIDs []string
	for i := range cands {
		if c := &cands[i]; c.CaseID != "" && c.MainResult == evidence.MainNotRun {
			ids, caseIDs = append(ids, c.ID), append(caseIDs, c.CaseID)
		}
	}
	if len(ids) == 0 {
		return
	}
	if !merged {
		logx.Warn(s.evidenceStore.MarkMainNotRun(ctx, ids, evidence.MainWhyNotMerged), "api.evidence.log.candidates_failed", "task", t.ID)
		return
	}
	def := s.projectDefaultBranch(ctx, projectID)
	env, err := s.evidenceStore.SandboxEnvironment(ctx, t.WorkspaceID, projectID)
	var info *evidence.SandboxInfo
	if err == nil {
		info = s.sandboxInfo(ctx, projectID, def, env.ID)
	}
	if why := mainNotRunWhy(err, s.evidenceSvc != nil, info); why != "" {
		logx.Warn(s.evidenceStore.MarkMainNotRun(ctx, ids, why), "api.evidence.log.candidates_failed", "task", t.ID)
		return
	}
	if def == "" {
		def = "main"
	}
	b, err := s.evidenceSvc.QueueSandbox(ctx, t.WorkspaceID, "candidate", evidence.SandboxBatchSpec{ProjectID: projectID,
		Branch: def, CaseIDs: caseIDs, Trigger: evidence.TriggerCandidate, TriggerRef: t.ID, TaskID: t.ID, Repeat: 2})
	if err != nil {
		logx.Warn(err, "api.evidence.log.candidates_failed", "task", t.ID)
		logx.Warn(s.evidenceStore.MarkMainNotRun(ctx, ids, evidence.MainWhySandboxFailed), "api.evidence.log.candidates_failed", "task", t.ID)
		return
	}
	logx.Warn(s.evidenceStore.MarkMainPending(ctx, ids, b.ID), "api.evidence.log.candidates_failed", "task", t.ID)
}

// mainNotRunWhy says why the project's Sandbox cannot check candidates on main, "" when it can. Only a
// project with no Sandbox environment is "no_sandbox"; one that has it but cannot start it gives the
// reason its Entornos card shows, so the two never disagree.
func mainNotRunWhy(envErr error, canQueue bool, info *evidence.SandboxInfo) string {
	switch {
	case envErr != nil && apperr.KindOf(envErr) == apperr.KindNotFound:
		return evidence.MainWhyNoSandbox
	case envErr != nil || !canQueue || info == nil:
		return evidence.MainWhySandboxUnavailable
	case info.Available:
		return ""
	case info.Reason != "":
		return info.Reason
	}
	return evidence.MainWhySandboxUnavailable
}

// onEvidenceBatchHandled runs once per closed batch.
func (s *Server) onEvidenceBatchHandled(ctx context.Context, b *evidence.Batch) {
	if b.Trigger == evidence.TriggerCandidate {
		logx.Warn(s.evidenceStore.OnMainBatch(ctx, b), "api.evidence.log.candidates_failed", "task", b.TaskID)
	}
	if b.CollectionID != "" {
		s.collectionAlert(ctx, b)
	}
}
