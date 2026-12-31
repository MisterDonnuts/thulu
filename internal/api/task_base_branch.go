package api

import (
	"context"
	"maps"
	"net/http"
	"slices"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/project"
	"github.com/MisterDonnuts/thulu/internal/task"
)

func (s *Server) basesFor(ctx context.Context, prev *task.Task, projectIDs []string, want map[string]string) (map[string]string, error) {
	out := s.keptBases(ctx, prev, projectIDs)
	for _, pid := range slices.Sorted(maps.Keys(want)) {
		if !slices.Contains(projectIDs, pid) {
			return nil, apperr.Invalid("api.tasks.errors.base_branch_other_project", "project", pid)
		}
		proj, err := s.projectStore.Get(ctx, pid)
		if err != nil {
			return nil, err
		}
		base := strings.TrimSpace(want[pid])
		if base == proj.DefaultBranch {
			base = ""
		}
		if base == out[pid] {
			continue
		}
		if err := s.checkBaseChange(ctx, prev, proj, base); err != nil {
			return nil, err
		}
		if base == "" {
			delete(out, pid)
		} else {
			out[pid] = base
		}
	}
	return out, nil
}

func (s *Server) keptBases(ctx context.Context, prev *task.Task, projectIDs []string) map[string]string {
	out := map[string]string{}
	if prev == nil {
		return out
	}
	for pid, base := range prev.BaseBranches {
		if slices.Contains(projectIDs, pid) || s.taskHasCode(ctx, prev, pid) {
			out[pid] = base
		}
	}
	return out
}

func (s *Server) checkBaseChange(ctx context.Context, prev *task.Task, proj *project.Project, base string) error {
	if prev != nil {
		running := s.taskDispatcher != nil && s.taskDispatcher.RunInFlight(prev.ID)
		if running || s.taskHasCode(ctx, prev, proj.ID) {
			return apperr.Conflict("api.tasks.errors.base_branch_locked", "project", proj.Name)
		}
		if base == project.TaskBranchName(prev.ID) {
			return apperr.Invalid("api.tasks.errors.base_branch_own", "branch", base)
		}
	}
	if base == "" {
		return nil
	}
	return s.projectStore.CheckBaseBranch(ctx, proj.ID, base, s.fetchToken(ctx, proj.ID))
}

func (s *Server) patchProjects(r *http.Request, prev *task.Task, p *task.Patch, bases map[string]string) error {
	if badPID := s.invisiblePatchProject(r, *p); badPID != "" {
		return apperr.Invalid("api.tasks.errors.project_not_found", "project", badPID)
	}
	return s.patchBases(r.Context(), prev, p, bases)
}

func (s *Server) patchBases(ctx context.Context, prev *task.Task, p *task.Patch, want map[string]string) error {
	if len(want) > 0 && prev.IsSubtask() {
		return apperr.Invalid("api.tasks.errors.base_branch_subtask")
	}
	if len(want) == 0 && (p.ProjectIDs == nil || len(prev.BaseBranches) == 0) {
		return nil
	}
	ids := prev.ProjectIDs
	if p.ProjectIDs != nil {
		ids = *p.ProjectIDs
	}
	bases, err := s.basesFor(ctx, prev, ids, want)
	if err != nil {
		return err
	}
	if !maps.Equal(bases, prev.BaseBranches) {
		p.BaseBranches = bases
	}
	return nil
}

func (s *Server) taskHasCode(ctx context.Context, t *task.Task, projectID string) bool {
	openPR := t.PRURLs[projectID] != "" && t.MergeSHAs[projectID] == ""
	if t.WorktreePaths[projectID] != "" || openPR || s.projectStore.HasTaskBranch(ctx, projectID, t.ID) {
		return true
	}
	if t.BranchName == "" || !slices.Contains(t.ProjectIDs, projectID) && t.BaseBranches[projectID] == "" {
		return false
	}
	proj, err := s.projectStore.Get(ctx, projectID)
	return err == nil && proj.CodeOnRunner()
}

func (s *Server) savePatch(ctx context.Context, prev *task.Task, p task.Patch) (*task.Task, error) {
	if p.BaseBranches == nil || s.taskDispatcher == nil {
		return s.taskStore.Update(ctx, prev.ID, p)
	}
	var updated *task.Task
	err := s.taskDispatcher.WithCodeLocked(prev.ID, func() error {
		cur, err := s.taskStore.GetRow(ctx, prev.ID)
		if err != nil {
			return err
		}
		for _, pid := range prev.ProjectIDs {
			if p.BaseBranches[pid] != cur.BaseBranches[pid] && s.taskHasCode(ctx, cur, pid) {
				return apperr.Conflict("api.tasks.errors.base_branch_locked", "project", s.projectName(ctx, pid))
			}
		}
		updated, err = s.taskStore.Update(ctx, prev.ID, p)
		return err
	})
	return updated, err
}

func (s *Server) copyBases(ctx context.Context, src *task.Task) (map[string]string, error) {
	owner := src
	if src.IsSubtask() {
		parent, err := s.taskStore.GetRow(ctx, src.ParentID)
		if err != nil {
			return nil, err
		}
		owner = parent
	}
	out := map[string]string{}
	for pid, base := range owner.BaseBranches {
		if slices.Contains(src.ProjectIDs, pid) {
			out[pid] = base
		}
	}
	return out, nil
}

func (s *Server) taskBranchMerged(ctx context.Context, t *task.Task, projectID, base string) bool {
	id, ok := strings.CutPrefix(base, project.TaskBranchName(""))
	if !ok {
		return false
	}
	other, err := s.taskStore.GetRow(ctx, id)
	return err == nil && other.WorkspaceID == t.WorkspaceID && other.MergeSHAs[projectID] != ""
}

func (s *Server) baseGone(ctx context.Context, projectID, base string) bool {
	gone, err := s.projectStore.BranchGone(ctx, projectID, base, s.fetchToken(ctx, projectID))
	logx.Warn(err, "api.tasks.log.check_base_branch", "project", projectID, "branch", base)
	return err == nil && gone
}

func (s *Server) baseLanded(ctx context.Context, t *task.Task, projectID, base string) bool {
	if !s.baseGone(ctx, projectID, base) {
		return false
	}
	if s.taskBranchMerged(ctx, t, projectID, base) {
		return true
	}
	landed, err := s.projectStore.BranchLanded(ctx, projectID, base, s.fetchToken(ctx, projectID))
	logx.Warn(err, "api.tasks.log.check_base_branch", "project", projectID, "branch", base)
	return err == nil && landed
}

func (s *Server) followDefault(ctx context.Context, taskID, projectID, base string) bool {
	drop := func() error {
		cur, err := s.taskStore.GetRow(ctx, taskID)
		if err != nil {
			return err
		}
		bases := maps.Clone(cur.BaseBranches)
		delete(bases, projectID)
		_, err = s.taskStore.Update(ctx, taskID, task.Patch{BaseBranches: bases})
		return err
	}
	var err error
	if s.taskDispatcher != nil {
		err = s.taskDispatcher.WithCodeLocked(taskID, drop)
	} else {
		err = drop()
	}
	if err != nil {
		logx.Warn(err, "api.tasks.log.follow_default", "task", taskID, "project", projectID)
		return false
	}
	s.mergeNote(ctx, taskID, task.NoteOf("api.merges.comments.base_retired",
		"branch", base, "project", s.projectName(ctx, projectID), "default", s.projectDefaultBranch(ctx, projectID)))
	return true
}

func (s *Server) taskBaseBranch(ctx context.Context, projectID, taskID string) string {
	if s.projectStore == nil {
		return ""
	}
	p, err := s.projectStore.ForTask(ctx, projectID, taskID)
	if err != nil {
		return ""
	}
	return p.DefaultBranch
}

func (s *Server) writeBriefRepoBase(ctx context.Context, b *strings.Builder, t *task.Task, proj *project.Project, usual string) {
	branch := proj.DefaultBranch
	if branch == "" {
		return
	}
	b.WriteString(i18n.Text("api.tasks.prompts.brief_repo_branch", "branch", branch))
	if base := s.projectStore.WorktreeBase(ctx, proj.ID, t.ID); base != "" {
		b.WriteString(i18n.Text("api.tasks.prompts.brief_repo_base", "sha", base, "branch", branch))
	}
	if branch == usual {
		return
	}
	b.WriteString(i18n.Text("api.tasks.prompts.brief_repo_own_base", "branch", branch, "default", usual))
	if t.WorktreePaths[proj.ID] == "" && s.kube == nil && !proj.RunsOnRunner() {
		b.WriteString(i18n.Text("api.tasks.prompts.brief_repo_base_unmounted", "branch", branch, "default", usual))
	}
}
