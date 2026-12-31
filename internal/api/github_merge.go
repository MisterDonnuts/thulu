package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	ghrest "github.com/MisterDonnuts/thulu/internal/github"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/project"
	stagepkg "github.com/MisterDonnuts/thulu/internal/stage"
	"github.com/MisterDonnuts/thulu/internal/task"
	"github.com/MisterDonnuts/thulu/internal/types"
)

type prMerge struct {
	ProjectID string
	PRURL     string
	SHA       string
	Base      string
	Head      string
	By        string
	Source    string
	Recorded  bool
}

const (
	mergeSourceWebhook   = "webhook"
	mergeSourceHosted    = "hosted"
	mergeSourceHeld      = "held"
	mergeSourceReconcile = "reconcile"
)

type mergeOutcome string

const (
	mergeMoved       mergeOutcome = "moved"
	mergeRecorded    mergeOutcome = "recorded"
	mergeWaiting     mergeOutcome = "waiting"
	mergeOutOfOrder  mergeOutcome = "out_of_order"
	mergeDeferred    mergeOutcome = "deferred"
	mergeOtherBranch mergeOutcome = "other_branch"
	mergeOtherHead   mergeOutcome = "other_head"
	mergeFailed      mergeOutcome = "failed"
)

func (s *Server) onPRMerged(ctx context.Context, t *task.Task, m prMerge) mergeOutcome {
	if t == nil || m.SHA == "" || m.ProjectID == "" {
		return mergeFailed
	}
	if s.mergedElsewhere(ctx, t, m) {
		return mergeOtherBranch
	}
	if m.Head != "" && !taskOwnsBranch(t, m.Head) {
		if m.Source != mergeSourceReconcile {
			s.mergeNote(ctx, t.ID, task.NoteOf("api.merges.comments.other_head",
				"url", m.PRURL, "head", m.Head, "branch", project.TaskBranchName(t.ID)))
		}
		return mergeOtherHead
	}
	updated, changed, err := s.taskStore.SetMergeSHA(ctx, t.ID, m.ProjectID, m.SHA)
	if err != nil {
		logx.Warn(err, "api.merges.log.save_sha", "task", t.ID)
		return mergeFailed
	}
	if changed && !m.Recorded {
		s.recordPRMerge(ctx, updated, m)
	}
	if changed && len(s.unmergedProjects(ctx, updated)) == 0 {
		s.kickCandidates(ctx, updated.ID)
	}
	out, stage := s.advanceMerged(ctx, updated, m.By)
	if changed {
		s.commentMergeOutcome(ctx, updated, m, out, stage)
		if def := s.projectDefaultBranch(ctx, m.ProjectID); def != "" && m.Base != "" && m.Base != def {
			s.mergeNote(ctx, t.ID, task.NoteOf("api.merges.comments.not_in_default", "base", m.Base, "default", def))
		}
	}
	return out
}

func (s *Server) mergedElsewhere(ctx context.Context, t *task.Task, m prMerge) bool {
	base := s.taskBaseBranch(ctx, m.ProjectID, t.ID)
	if base == "" || m.Base == "" || m.Base == base || s.mergedPastBase(ctx, t, m, base) {
		return false
	}
	if m.Source != mergeSourceReconcile {
		s.mergeNote(ctx, t.ID, task.NoteOf("api.merges.comments.other_branch",
			"url", m.PRURL, "base", m.Base, "default", base))
	}
	return true
}

func (s *Server) mergedPastBase(ctx context.Context, t *task.Task, m prMerge, base string) bool {
	if m.Base != s.projectDefaultBranch(ctx, m.ProjectID) {
		return false
	}
	if !s.taskBranchMerged(ctx, t, m.ProjectID, base) && !s.baseGone(ctx, m.ProjectID, base) {
		return false
	}
	return s.followDefault(ctx, t.ID, m.ProjectID, base)
}

func (s *Server) recordPRMerge(ctx context.Context, t *task.Task, m prMerge) {
	payload := map[string]string{
		"project": m.ProjectID, "pr_url": m.PRURL, "merge_sha": m.SHA, "base": m.Base, "by": m.By, "source": m.Source,
	}
	summary := i18n.Text("api.merges.events.merged", "url", m.PRURL, "sha", shortSHA(m.SHA), "by", m.By)
	logx.Warn(s.taskStore.RecordEvent(ctx, t.ID, task.EventBranchMerged, m.ProjectID, m.By, summary, payload),
		"api.merges.log.record", "task", t.ID)
}

func (s *Server) commentMergeOutcome(ctx context.Context, t *task.Task, m prMerge, out mergeOutcome, stage task.Stage) {
	sha := shortSHA(m.SHA)
	switch out {
	case mergeMoved:
		s.mergeNote(ctx, t.ID, task.NoteOf("api.merges.comments.moved",
			"url", m.PRURL, "by", m.By, "sha", sha, "stage", s.taskDispatcher.StageNote(t, stage)))
	case mergeWaiting:
		s.mergeNote(ctx, t.ID, task.NoteOf("api.merges.comments.waiting",
			"url", m.PRURL, "sha", sha, "projects", strings.Join(s.unmergedProjectNames(ctx, t), ", ")))
	case mergeOutOfOrder:
		s.mergeNote(ctx, t.ID, task.NoteOf("api.merges.comments.out_of_order",
			"url", m.PRURL, "sha", sha, "stage", s.taskDispatcher.StageNote(t, t.Stage)))
	case mergeDeferred:
		s.mergeNote(ctx, t.ID, task.NoteOf("api.merges.comments.deferred",
			"url", m.PRURL, "sha", sha, "stage", s.taskDispatcher.StageNote(t, stage)))
	case mergeRecorded, mergeOtherBranch, mergeOtherHead, mergeFailed:
	}
}

func (s *Server) mergeNote(ctx context.Context, taskID string, n task.Note) {
	if _, err := s.taskStore.AddNote(ctx, taskID, "", task.SourceSystem, "octopus", n); err != nil {
		logx.Warn(err, "api.merges.log.comment", "task", taskID)
	}
}

func (s *Server) advanceMerged(ctx context.Context, t *task.Task, by string) (mergeOutcome, task.Stage) {
	reg := s.stagesFor(t)
	target, ok := mergeTargetOf(reg)
	if !ok || t.ArchivedAt != nil {
		return mergeRecorded, ""
	}
	if len(s.unmergedProjects(ctx, t)) > 0 {
		return mergeWaiting, target
	}
	cur, known := reg.Get(t.Stage)
	tgt, _ := reg.Get(target)
	if !known || cur.Terminal || cur.Position >= tgt.Position {
		return mergeRecorded, target
	}
	if !afterPROpening(reg, cur) {
		return mergeOutOfOrder, target
	}
	if t.Status == task.StatusRunning || s.taskDispatcher != nil && s.taskDispatcher.RunInFlight(t.ID) {
		return mergeDeferred, target
	}
	_, v, err := s.moveTaskStage(ctx, t, stageMove{
		To: target, Cause: task.GateMerge, Via: task.ViaMerge, Actor: by, Fenced: true,
		Extra:     map[string]any{"merge_shas": t.MergeSHAs},
		WaiveNote: i18n.Text("api.merges.waived_note", "by", by),
	})
	switch {
	case errors.Is(err, task.ErrRunInFlight):
		return mergeDeferred, target
	case task.IsStageChanged(err):
		return mergeRecorded, target
	case err != nil:
		logx.Warn(err, "api.merges.log.move", "task", t.ID)
		return mergeFailed, target
	case !v.Passed:
		return mergeFailed, target
	}
	return mergeMoved, target
}

func taskOwnsBranch(t *task.Task, head string) bool {
	return head == project.TaskBranchName(t.ID) || t.BranchName != "" && head == t.BranchName
}

func mergeTargetOf(reg stagepkg.Registry) (task.Stage, bool) {
	list := reg.List()
	for i := range list {
		if list[i].MergeTarget {
			return list[i].ID, true
		}
	}
	return "", false
}

func afterPROpening(reg stagepkg.Registry, cur types.StageInfo) bool {
	list := reg.List()
	for i := range list {
		if (list[i].OpenPR || list[i].PRDraft) && list[i].Position <= cur.Position {
			return true
		}
	}
	return false
}

func (s *Server) unmergedProjects(ctx context.Context, t *task.Task) []string {
	var missing []string
	need := func(pid string) {
		if t.MergeSHAs[pid] == "" && !slices.Contains(missing, pid) {
			missing = append(missing, pid)
		}
	}
	for pid, url := range t.PRURLs {
		if url != "" {
			need(pid)
		}
	}
	for _, pid := range t.ProjectIDs {
		if t.PRURLs[pid] == "" && t.MergeSHAs[pid] == "" && s.isUploadProject(ctx, pid) && s.uploadChanged(ctx, t, pid) {
			need(pid)
		}
	}
	slices.Sort(missing)
	return missing
}

func (s *Server) uploadChanged(ctx context.Context, t *task.Task, pid string) bool {
	if _, err := s.projectStore.BranchCommit(ctx, pid, project.ResultBranchName(t.SandboxRootID())); err == nil {
		return true
	}
	wt, err := s.worktreeGitForProject(ctx, t, pid)
	if err != nil {
		_, berr := s.projectStore.BranchCommit(ctx, pid, project.TaskBranchName(worktreeOwner(s.kube != nil, t)))
		return apperr.KindOf(berr) != apperr.KindNotFound
	}
	if dirty, dirtyErr := wt.HasChanges(); dirtyErr != nil || dirty {
		return true
	}
	ahead, err := wt.HasCommitsAhead()
	return err != nil || ahead
}

func (s *Server) unmergedProjectNames(ctx context.Context, t *task.Task) []string {
	ids := s.unmergedProjects(ctx, t)
	for i, id := range ids {
		if p, err := s.projectStore.Get(ctx, id); err == nil && p.Name != "" {
			ids[i] = p.Name
		}
	}
	return ids
}

func (s *Server) isUploadProject(ctx context.Context, projectID string) bool {
	if s.projectStore == nil {
		return false
	}
	p, err := s.projectStore.Get(ctx, projectID)
	return err == nil && p.Hosted()
}

func (s *Server) projectDefaultBranch(ctx context.Context, projectID string) string {
	if s.projectStore == nil {
		return ""
	}
	p, err := s.projectStore.Get(ctx, projectID)
	if err != nil {
		return ""
	}
	return p.DefaultBranch
}

func (s *Server) githubMergeHook(ctx context.Context, event string, raw []byte) {
	if event != "pull_request" {
		return
	}
	var ev githubEventPayload
	if err := json.Unmarshal(raw, &ev); err != nil || ev.Action != "closed" || ev.PullRequest.HTMLURL == "" {
		return
	}
	ws := s.githubEventWorkspace(ctx, ev)
	t := s.taskForPR(ctx, ws, ev.PullRequest.HTMLURL)
	if t == nil {
		return
	}
	projectID := prProject(t, ev.PullRequest.HTMLURL)
	if !ev.PullRequest.Merged {
		s.mergeNote(ctx, t.ID, task.NoteOf("api.merges.comments.closed_unmerged",
			"url", ev.PullRequest.HTMLURL, "by", ev.Sender.Login))
		return
	}
	by := ev.PullRequest.MergedBy.Login
	if by == "" {
		by = ev.Sender.Login
	}
	s.onPRMerged(ctx, t, prMerge{
		ProjectID: projectID, PRURL: ev.PullRequest.HTMLURL, SHA: ev.PullRequest.MergeCommitSHA,
		Base: ev.PullRequest.Base.Ref, Head: ev.PullRequest.Head.Ref, By: "github:" + by, Source: mergeSourceWebhook,
	})
}

func (s *Server) prMergedFromAPI(ctx context.Context, t *task.Task, projectID string, pr *ghrest.PullRequest, by, source string) mergeOutcome {
	sha := ghrest.MergeSHAOf(pr)
	if sha == "" {
		return mergeFailed
	}
	if by == "" {
		by = "github:" + pr.MergedByLogin()
	}
	return s.onPRMerged(ctx, t, prMerge{
		ProjectID: projectID, PRURL: pr.HTMLURL, SHA: sha, Base: pr.Base.Ref, Head: pr.Head.Ref, By: by, Source: source,
	})
}

func (s *Server) heldMergeLanded(r *http.Request, token string, req *ghrest.MergeReq, res *ghrest.MergeResp) {
	ctx := context.WithoutCancel(r.Context())
	proj, err := s.heldGithubProject(r)
	if err != nil {
		return
	}
	pr, err := ghrest.GetPR(ctx, token, req.Owner, req.Repo, req.Number)
	if err != nil {
		logx.Warn(err, "api.merges.log.reconcile_read", "url", req.Owner+"/"+req.Repo)
		return
	}
	if !pr.Merged || pr.MergeCommitSHA == "" {
		pr.Merged, pr.MergeCommitSHA = true, res.SHA
	}
	t := s.taskForPR(ctx, proj.WorkspaceID, pr.HTMLURL)
	if t == nil {
		return
	}
	pid := prProject(t, pr.HTMLURL)
	if pid == "" {
		pid = proj.ID
	}
	s.prMergedFromAPI(ctx, t, pid, pr, authorLabel(r), mergeSourceHeld)
}

func prProject(t *task.Task, url string) string {
	for pid, u := range t.PRURLs {
		if u == url {
			return pid
		}
	}
	return ""
}

type prMergeState struct {
	mu       sync.Mutex
	lastHook map[string]time.Time
	quiet    map[string]time.Time
}

func (p *prMergeState) silence(url string, until time.Time) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.quiet == nil {
		p.quiet = map[string]time.Time{}
	}
	p.quiet[url] = until
}

func (p *prMergeState) silenced(url string, now time.Time) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	until, ok := p.quiet[url]
	if ok && !now.Before(until) {
		delete(p.quiet, url)
		return false
	}
	return ok
}

func (p *prMergeState) sawHook(repo string, at time.Time) {
	if repo == "" {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.lastHook == nil {
		p.lastHook = map[string]time.Time{}
	}
	p.lastHook[strings.ToLower(repo)] = at
}

func (p *prMergeState) hookedSince(repo string, since time.Time) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	at, ok := p.lastHook[strings.ToLower(repo)]
	return ok && at.After(since)
}

func (s *Server) noteGithubHook(raw []byte) {
	var ev struct {
		Repository struct {
			FullName string `json:"full_name"`
		} `json:"repository"`
	}
	if json.Unmarshal(raw, &ev) == nil {
		s.prMerges.sawHook(ev.Repository.FullName, time.Now())
	}
}
