package api

import (
	"context"
	"errors"
	"net/http"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/github"
	"github.com/MisterDonnuts/thulu/internal/githubapp"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/task"
)

type checksHold = task.ChecksHold

func (s *Server) approvalWaitsForChecks(t *task.Task, a *task.Approval) bool {
	return task.WaitsForChecks(s.stagesFor(t), a)
}

func (s *Server) prOwnerTask(ctx context.Context, t *task.Task) *task.Task {
	if len(t.PRURLs) > 0 || t.ParentID == "" {
		return t
	}
	root, err := s.taskStore.GetRow(ctx, t.SandboxRootID())
	if err != nil {
		logx.Warn(err, "api.approvals.log.checks_root", "task", t.ID)
		return t
	}
	return root
}

func (s *Server) requiredChecksHolds(ctx context.Context, t *task.Task) []checksHold {
	owner := s.prOwnerTask(ctx, t)
	var out []checksHold
	for _, pid := range prProjectOrder(owner) {
		if h, ok := s.prChecksHold(ctx, owner, pid); ok {
			out = append(out, h)
		}
	}
	return out
}

func (s *Server) prChecksHold(ctx context.Context, t *task.Task, projectID string) (checksHold, bool) {
	prURL := t.PRURLs[projectID]
	owner, repo, number, ok := github.ParsePRURL(prURL)
	if !ok {
		return checksHold{}, false
	}
	if s.projectStore != nil {
		// Never spend one workspace's credential on a PR URL another workspace's task carries.
		if p, err := s.projectStore.Get(ctx, projectID); err == nil && p != nil &&
			p.WorkspaceID != "" && t.WorkspaceID != "" && p.WorkspaceID != t.WorkspaceID {
			return checksHold{}, false
		}
	}
	hold := checksHold{ProjectID: projectID, URL: prURL, Number: number}
	tok, checks, err := s.prStatusToken(ctx, projectID)
	if errors.Is(err, githubapp.ErrNoCredential) {
		return checksHold{}, false
	}
	if err != nil {
		logx.Warn(err, "api.pull_requests.log.token_failed", "project", projectID)
		hold.State = github.RequiredUnknown
		return hold, true
	}
	gen := s.gh.prs.generation()
	st, err := github.FetchPRStatus(ctx, tok.Token, owner, repo, number, checks)
	if err != nil {
		logx.Warn(err, "api.approvals.log.checks_read", "pr", prURL)
		hold.State = github.RequiredUnknown
		return hold, true
	}
	s.gh.prs.put(gen, prURL, owner, repo, number, st)
	if !st.Required.Holds() {
		return checksHold{}, false
	}
	hold.RequiredStatus = st.Required
	return hold, true
}

type checksBlock struct {
	waive bool
	label string
	holds []checksHold
}

func (b *checksBlock) key() string {
	if b.waive {
		return "api.approvals.errors.required_checks_waive"
	}
	return "api.approvals.errors.required_checks"
}

func (b *checksBlock) status() int {
	if b.waive {
		return http.StatusForbidden
	}
	return http.StatusConflict
}

func (b *checksBlock) body(ctx context.Context) map[string]any {
	return keyedRefusal(ctx, map[string]any{"required_checks": b.holds}, b.key(),
		"approval", b.label, "checks", task.ChecksText(ctx, b.holds))
}

func (b *checksBlock) err(ctx context.Context) error {
	reason := task.ChecksText(ctx, b.holds)
	if b.waive {
		return apperr.Forbidden(b.key(), "approval", b.label, "checks", reason)
	}
	return apperr.Conflict(b.key(), "approval", b.label, "checks", reason)
}

func (s *Server) checksDecision(
	ctx context.Context, t *task.Task, a *task.Approval, decision task.ApprovalStatus,
) (block *checksBlock, waiting []checksHold) {
	if decision != task.ApprovalApproved && decision != task.ApprovalWaived {
		return nil, nil
	}
	if !s.approvalWaitsForChecks(t, a) {
		return nil, nil
	}
	waive := decision == task.ApprovalWaived
	if waive && auth.CallerRole(ctx).AtLeast(auth.RoleAdmin) {
		return nil, nil
	}
	holds := s.requiredChecksHolds(ctx, t)
	if len(holds) == 0 {
		return nil, nil
	}
	if !waive && !task.AnyBlocks(holds) {
		return nil, holds
	}
	return &checksBlock{waive: waive, label: a.Label, holds: holds}, nil
}

func (s *Server) decisionChecks(ctx context.Context, t *task.Task, aid string, decision task.ApprovalStatus) (*checksBlock, []checksHold) {
	a, err := s.taskStore.GetApproval(ctx, aid)
	if err != nil || a.TaskID != t.ID {
		return nil, nil
	}
	return s.checksDecision(ctx, t, a, decision)
}

func (s *Server) mergeChecksHolds(ctx context.Context, t *task.Task) []checksHold {
	reg := s.stagesFor(t)
	target, _ := mergeTargetOf(reg)
	list, err := s.taskStore.ListApprovals(ctx, t.ID)
	if err != nil {
		logx.Warn(err, "task.approvals.log.gate", "task", t.ID)
	}
	if !task.MergeWaitsForChecks(reg, t, list, target) {
		return nil
	}
	return s.requiredChecksHolds(ctx, t)
}

func (s *Server) noteApprovedAheadOfChecks(ctx context.Context, t *task.Task, a *task.Approval, waiting []checksHold) {
	if len(waiting) == 0 || a.Status != task.ApprovalApproved {
		return
	}
	n := task.NoteOf("api.approvals.comments.approved_ahead_of_checks", "approval", a.Label,
		"stage", s.taskDispatcher.StageNote(t, a.Stage), "checks", task.ChecksText(ctx, waiting))
	if _, err := s.taskStore.AddNote(ctx, t.ID, "", task.SourceSystem, "octopus", n); err != nil {
		logx.Warn(err, "api.approvals.log.checks_note", "task", t.ID)
	}
}
