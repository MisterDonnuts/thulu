package hostrun

import (
	"context"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/runner"
)

// heads reads each project's branch after the run's work is committed (runner.ProjectHead). A
// project whose tree could not be read is left out, and its stage pass carries no commit.
func (j *job) heads(ctx context.Context) []runner.ProjectHead {
	var out []runner.ProjectHead
	for i := range j.spec.Projects {
		p := &j.spec.Projects[i]
		wt := j.wts[p.ID]
		if wt == "" {
			continue
		}
		h, err := projectHead(ctx, wt, p.ID, j.spec.ReturnBase[p.ID])
		if err != nil {
			logx.Warn(err, "hostrun.log.heads_failed", "project", p.ID, "job", j.spec.ID)
			continue
		}
		out = append(out, h)
	}
	return out
}

func projectHead(ctx context.Context, wt, projectID, base string) (runner.ProjectHead, error) {
	commit, err := git(ctx, wt, "rev-parse", "--verify", "HEAD^{commit}")
	if err != nil {
		return runner.ProjectHead{}, err
	}
	tree, err := git(ctx, wt, "rev-parse", "--verify", "HEAD^{tree}")
	if err != nil {
		return runner.ProjectHead{}, err
	}
	h := runner.ProjectHead{ProjectID: projectID, Commit: strings.TrimSpace(commit), Tree: strings.TrimSpace(tree)}
	if base == "" {
		return h, nil
	}
	stat, err := git(ctx, wt, "diff", "--numstat", "--no-renames", "-z", base, h.Commit, "--")
	if err != nil {
		h.ReturnDiffError = apperr.Text(err)
		return h, nil
	}
	h.ReturnDiff = runner.ParseNumstat(stat)
	return h, nil
}
