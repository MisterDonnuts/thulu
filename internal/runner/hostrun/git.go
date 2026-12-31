package hostrun

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/logx"
)

func git(ctx context.Context, dir string, args ...string) (string, error) {
	return gitEnv(ctx, os.Environ(), dir, args...)
}

func gitEnv(ctx context.Context, env []string, dir string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", args...) //nolint:gosec // G204: fixed git verbs; refs come from the daemon's job and are checked
	cmd.Dir = dir
	cmd.Env = append(slices.Clip(env), "GIT_TERMINAL_PROMPT=0")
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	cmd.WaitDelay = killGrace
	if err := cmd.Run(); err != nil {
		return "", apperr.Wrap(err, "hostrun.errors.git", "args", strings.Join(args, " "),
			"output", strings.TrimSpace(errb.String()))
	}
	return strings.TrimSpace(out.String()), nil
}

func refExists(ctx context.Context, repo, ref string) bool {
	_, err := git(ctx, repo, "rev-parse", "--verify", "--quiet", ref+"^{commit}")
	return err == nil
}

func isAncestor(ctx context.Context, repo, a, b string) bool {
	_, err := git(ctx, repo, "merge-base", "--is-ancestor", a, b)
	return err == nil
}

func validRef(ctx context.Context, repo, ref string) error {
	if ref == "" || strings.HasPrefix(ref, "-") {
		return apperr.Invalid("hostrun.errors.bad_ref", "ref", ref)
	}
	if _, err := git(ctx, repo, "check-ref-format", "--branch", ref); err != nil {
		return apperr.Invalid("hostrun.errors.bad_ref", "ref", ref)
	}
	return nil
}

var fetchTimeout = 60 * time.Second

func baseRef(ctx context.Context, repo, defaultBranch string) (string, error) {
	err := fetchOrigin(ctx, repo, defaultBranch)
	logx.Warn(err, "hostrun.log.fetch_failed", "branch", defaultBranch, "repo", repo)
	for _, ref := range []string{"refs/remotes/origin/" + defaultBranch, "refs/heads/" + defaultBranch} {
		if refExists(ctx, repo, ref) {
			return ref, nil
		}
	}
	return "", apperr.NotFound("hostrun.errors.base_branch_missing", "branch", defaultBranch, "repo", filepath.Base(repo))
}

func fetchOrigin(ctx context.Context, repo, branch string) error {
	fctx, cancel := context.WithTimeout(ctx, fetchTimeout)
	defer cancel()
	_, err := git(fctx, repo, "fetch", "--quiet", "origin", "+refs/heads/"+branch+":refs/remotes/origin/"+branch)
	return err
}

func fetchBranch(ctx context.Context, repo, branch string) bool {
	return fetchOrigin(ctx, repo, branch) == nil && refExists(ctx, repo, "refs/remotes/origin/"+branch)
}

func ensureTaskWorktree(ctx context.Context, repo, wt, branch, defaultBranch string) (bool, error) {
	onOrigin := fetchBranch(ctx, repo, branch)
	if _, err := os.Stat(filepath.Join(wt, ".git")); err == nil {
		if onOrigin {
			_, err := git(ctx, wt, "merge", "--quiet", "--ff-only", "origin/"+branch)
			logx.Warn(err, "hostrun.log.fast_forward_failed", "branch", branch, "path", wt)
		}
		return false, nil
	}
	if err := os.MkdirAll(filepath.Dir(wt), 0o750); err != nil {
		return false, apperr.Wrap(err, "hostrun.errors.worktree", "path", wt)
	}
	if _, err := git(ctx, repo, "worktree", "prune"); err != nil {
		logx.Warn(err, "hostrun.log.prune_failed", "repo", repo)
	}
	var err error
	switch {
	case refExists(ctx, repo, "refs/heads/"+branch):
		_, err = git(ctx, repo, "worktree", "add", wt, branch)
		if err == nil && onOrigin {
			_, ferr := git(ctx, wt, "merge", "--quiet", "--ff-only", "origin/"+branch)
			logx.Warn(ferr, "hostrun.log.fast_forward_failed", "branch", branch, "path", wt)
		}
	case onOrigin:
		_, err = git(ctx, repo, "worktree", "add", "-b", branch, wt, "origin/"+branch)
	default:
		var base string
		if base, err = baseRef(ctx, repo, defaultBranch); err != nil {
			return false, err
		}
		_, err = git(ctx, repo, "worktree", "add", "--no-track", "-b", branch, wt, base)
	}
	if err != nil {
		return false, err
	}
	if _, err = git(ctx, repo, "config", "branch."+branch+".remote", "origin"); err != nil {
		logx.Warn(err, "hostrun.log.upstream_failed", "branch", branch, "repo", repo)
		return true, nil
	}
	_, err = git(ctx, repo, "config", "branch."+branch+".merge", "refs/heads/"+branch)
	logx.Warn(err, "hostrun.log.upstream_failed", "branch", branch, "repo", repo)
	return true, nil
}

func excludeProjectFiles(repo string, files []string) error {
	var b strings.Builder
	b.WriteString("# octopus runner: files copied from the checkout (project_files)\n") //i18n:ignore a comment in a git file
	for _, f := range files {
		b.WriteString("/" + filepath.ToSlash(filepath.Clean(f)) + "\n")
	}
	p := filepath.Join(repo, ".git", "info", "exclude")
	if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
		return apperr.Wrap(err, "hostrun.errors.worktree", "path", p)
	}
	if err := os.WriteFile(p, []byte(b.String()), 0o600); err != nil {
		return apperr.Wrap(err, "hostrun.errors.worktree", "path", p)
	}
	return nil
}

func readOnlyWorktree(ctx context.Context, repo, wt, branch, defaultBranch string) error {
	onOrigin := fetchBranch(ctx, repo, branch)
	local := refExists(ctx, repo, "refs/heads/"+branch)
	ref := branch
	switch {
	case local && onOrigin && isAncestor(ctx, repo, branch, "origin/"+branch):
		ref = "origin/" + branch
	case local:
	case onOrigin:
		ref = "origin/" + branch
	default:
		base, err := baseRef(ctx, repo, defaultBranch)
		if err != nil {
			return err
		}
		ref = base
	}
	if err := os.MkdirAll(filepath.Dir(wt), 0o750); err != nil {
		return apperr.Wrap(err, "hostrun.errors.worktree", "path", wt)
	}
	_, err := git(ctx, repo, "worktree", "add", "--detach", wt, ref)
	return err
}

func removeWorktree(ctx context.Context, repo, wt string) {
	_, err := git(ctx, repo, "worktree", "remove", "--force", wt)
	logx.Warn(err, "hostrun.log.worktree_remove_failed", "path", wt)
}

var commitTimeout = 2 * time.Minute

func commitAll(ctx context.Context, wt, msg string) error {
	ctx, cancel := context.WithTimeout(ctx, commitTimeout)
	defer cancel()
	status, err := git(ctx, wt, "status", "--porcelain")
	if err != nil || status == "" {
		return err
	}
	if _, err = git(ctx, wt, "add", "-A"); err != nil {
		return err
	}
	_, err = git(ctx, wt, "commit", "--quiet", "--no-verify", "-m", msg)
	return err
}

const pushTimeout = 2 * time.Minute

func pushBranch(ctx context.Context, wt, branch string) (commit, remote string, err error) {
	ctx, cancel := context.WithTimeout(ctx, pushTimeout)
	defer cancel()
	if _, err = git(ctx, wt, "push", "--quiet", "--force-with-lease", "--set-upstream", "origin", branch); err != nil {
		return "", "", err
	}
	if commit, err = git(ctx, wt, "rev-parse", "HEAD"); err != nil {
		return "", "", err
	}
	remote, rerr := git(ctx, wt, "remote", "get-url", "origin")
	logx.Warn(rerr, "hostrun.log.remote_url_failed", "path", wt)
	return commit, redactRemote(remote), nil
}

func redactRemote(u string) string {
	scheme, rest, ok := strings.Cut(u, "://")
	if !ok {
		return u
	}
	if at := strings.LastIndex(strings.SplitN(rest, "/", 2)[0], "@"); at >= 0 {
		rest = rest[at+1:]
	}
	return scheme + "://" + rest
}
