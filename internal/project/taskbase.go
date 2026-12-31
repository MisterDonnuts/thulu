package project

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/gatesprofile"
	"github.com/MisterDonnuts/thulu/internal/logx"
)

type TaskBaseFunc func(ctx context.Context, projectID, taskID string) (string, error)

func (s *Store) WithTaskBases(fn TaskBaseFunc) *Store {
	s.taskBase = fn
	return s
}

func (s *Store) ForTask(ctx context.Context, projectID, taskID string) (*Project, error) {
	proj, err := s.Get(ctx, projectID)
	if err != nil || s.taskBase == nil {
		return proj, err
	}
	base, err := s.taskBase(ctx, projectID, taskID)
	if err != nil {
		return nil, err
	}
	if base == "" {
		return proj, nil
	}
	if err := ValidateBranchName(base); err != nil {
		return nil, err
	}
	if base != proj.DefaultBranch {
		proj.DefaultBranch = base
		proj.GatesProfile = gatesprofile.WithBase(proj.GatesProfile, base)
	}
	return proj, nil
}

func (s *Store) FetchTaskBase(ctx context.Context, projectID, taskID, ghToken string) error {
	proj, err := s.ForTask(ctx, projectID, taskID)
	if err != nil {
		return err
	}
	if err := ValidateBranchName(proj.DefaultBranch); err != nil {
		return err
	}
	return fetchDefaultBranch(proj, ghToken)
}

const branchListTimeout = 15 * time.Second

func (s *Store) lsRemoteHeads(ctx context.Context, proj *Project, ghToken string, patterns ...string) ([]string, error) {
	if err := proj.checkout(); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, branchListTimeout)
	defer cancel()
	args := append(authRewriteArgs(ghToken), "ls-remote", "--heads", "origin")
	out, err := repoGit(proj.Path).OutputContext(ctx, proj.Path, append(args, patterns...)...)
	if err != nil {
		return nil, apperr.Wrap(errors.New(redactToken(err.Error(), ghToken)), "project.errors.git_ls_remote")
	}
	names := []string{}
	for _, line := range strings.Split(out, "\n") {
		if _, ref, ok := strings.Cut(line, "\t"); ok {
			names = append(names, strings.TrimPrefix(strings.TrimSpace(ref), "refs/heads/"))
		}
	}
	return names, nil
}

func (s *Store) RemoteBranches(ctx context.Context, projectID, ghToken string) ([]string, error) {
	proj, err := s.Get(ctx, projectID)
	if err != nil {
		return nil, err
	}
	if proj.Hosted() {
		return s.Branches(ctx, projectID)
	}
	all, err := s.lsRemoteHeads(ctx, proj, ghToken)
	if err != nil {
		return nil, err
	}
	return withoutTaskBranches(all), nil
}

func withoutTaskBranches(all []string) []string {
	return slices.DeleteFunc(slices.Clone(all), func(name string) bool {
		return strings.HasPrefix(name, taskBranchName("")) || strings.HasPrefix(name, ResultBranchName(""))
	})
}

func (s *Store) CheckBaseBranch(ctx context.Context, projectID, branch, ghToken string) error {
	if err := ValidateBranchName(branch); err != nil {
		return err
	}
	proj, err := s.Get(ctx, projectID)
	if err != nil {
		return err
	}
	if strings.HasPrefix(branch, ResultBranchName("")) {
		return apperr.Invalid("project.errors.base_branch_missing", "branch", branch, "name", proj.Name)
	}
	if proj.CodeOnRunner() {
		return nil
	}
	heads, err := s.lsRemoteHeads(ctx, proj, ghToken, "refs/heads/"+branch)
	if err != nil {
		if proj.checkout() == nil && gitRun(proj.Path, "rev-parse", "--verify", "--quiet", remoteBranchRef(branch)+"^{commit}") == nil {
			logx.Warn(err, "project.log.fetch_origin", "branch", branch, "path", proj.Path)
			return nil
		}
		return apperr.WrapKind(apperr.KindUnavailable, err, "project.errors.base_branch_unchecked",
			"branch", branch, "name", proj.Name)
	}
	if !slices.Contains(heads, branch) {
		return apperr.Invalid("project.errors.base_branch_missing", "branch", branch, "name", proj.Name)
	}
	proj.DefaultBranch = branch
	logx.Warn(fetchDefaultBranch(proj, ghToken), "project.log.fetch_origin", "branch", branch, "path", proj.Path)
	return nil
}

func (s *Store) BranchGone(ctx context.Context, projectID, branch, ghToken string) (bool, error) {
	if err := ValidateBranchName(branch); err != nil {
		return false, err
	}
	proj, err := s.Get(ctx, projectID)
	if err != nil {
		return false, err
	}
	heads, err := s.lsRemoteHeads(ctx, proj, ghToken, "refs/heads/"+branch)
	if err != nil {
		return false, err
	}
	return !slices.Contains(heads, branch), nil
}

func (s *Store) BranchLanded(ctx context.Context, projectID, branch, ghToken string) (bool, error) {
	if err := ValidateBranchName(branch); err != nil {
		return false, err
	}
	proj, err := s.Get(ctx, projectID)
	if err != nil {
		return false, err
	}
	if err := proj.checkout(); err != nil {
		return false, err
	}
	if err := fetchDefaultBranch(proj, ghToken); err != nil {
		return false, err
	}
	return gitRun(proj.Path, "merge-base", "--is-ancestor",
		remoteBranchRef(branch), remoteBranchRef(proj.DefaultBranch)) == nil, nil
}

func (s *Store) HasTaskBranch(ctx context.Context, projectID, taskID string) bool {
	if validateTaskID(taskID) != nil {
		return false
	}
	proj, err := s.Get(ctx, projectID)
	if err != nil || proj.checkout() != nil {
		return false
	}
	return branchExists(proj.Path, taskBranchName(taskID))
}

func (s *Store) ResumeTaskBranch(ctx context.Context, projectID, taskID, ghToken string) error {
	if err := validateTaskID(taskID); err != nil {
		return err
	}
	proj, err := s.Get(ctx, projectID)
	if err != nil {
		return err
	}
	if rerr := proj.ready(); rerr != nil {
		return rerr
	}
	branch := taskBranchName(taskID)
	if proj.Hosted() || branchExists(proj.Path, branch) {
		return nil
	}
	heads, err := s.lsRemoteHeads(ctx, proj, ghToken, "refs/heads/"+branch)
	if err != nil || !slices.Contains(heads, branch) {
		return err
	}
	proj.DefaultBranch = branch
	if ferr := fetchDefaultBranch(proj, ghToken); ferr != nil {
		return ferr
	}
	return gitRun(proj.Path, "branch", "--no-track", "--", branch, remoteBranchRef(branch))
}
