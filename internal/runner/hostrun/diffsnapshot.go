package hostrun

import (
	"bytes"
	"compress/gzip"
	"context"
	"log"
	"net/http"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/project"
	"github.com/MisterDonnuts/thulu/internal/runner"
)

// The task's changes for the Cambios tab of a project whose code lives on this machine
// (project.DiffSnapshot). Read after the run's work is committed, from the project's mirror, where
// the task branch and the default branch both live, with the daemon's own diff code. Sent only for
// the projects the job marks (runner.JobProject.DiffSnapshot): a project whose owner turned it off
// never leaves the machine. Nothing here fails the run; a snapshot that could not be read or sent
// is a warning on the run.

var (
	diffReadTimeout   = 2 * time.Minute
	diffUploadTimeout = 2 * time.Minute
	diffUploadTries   = 3
)

// diffSnapshots sends each marked project's diff, and the range from each approval the job names,
// and returns the warnings for what did not reach the daemon.
func (j *job) diffSnapshots(ctx context.Context) []string {
	var warnings []string
	for i := range j.spec.Projects {
		p := &j.spec.Projects[i]
		if !p.DiffSnapshot || p.FromDaemon() || j.wts[p.ID] == "" {
			continue
		}
		repo := j.r.cfg.mirrorDir(p.ID)
		froms := append([]string{""}, p.DiffFrom...)
		if len(froms) > runner.MaxDiffFrom+1 {
			froms = froms[:runner.MaxDiffFrom+1]
		}
		for _, from := range froms {
			if err := j.sendDiff(ctx, repo, p, from); err != nil {
				// A range whose commit the machine lost (a rebase since the approval) has nothing to send;
				// the tab says so.
				if from != "" && apperr.Code(err) == "project.errors.snapshot_from_missing" {
					continue
				}
				warnings = append(warnings, i18n.Text("hostrun.warnings.diff_snapshot_failed",
					"project", p.Name, "err", apperr.Text(err)))
				if from == "" {
					break
				}
			}
		}
	}
	return warnings
}

func (j *job) sendDiff(ctx context.Context, repo string, p *runner.JobProject, from string) error {
	rctx, cancel := context.WithTimeout(ctx, diffReadTimeout)
	snap, err := project.ReadDiffSnapshot(rctx, repo, p.Branch, p.DefaultBranch, from)
	cancel()
	if err != nil {
		return err
	}
	snap.ProjectID = p.ID
	raw, ok := project.FitDiffSnapshot(&snap, project.MaxDiffSnapshotBytes)
	if !ok {
		return apperr.Precondition("hostrun.errors.diff_snapshot_too_big", "max", project.MaxDiffSnapshotBytes)
	}
	var body bytes.Buffer
	zw := gzip.NewWriter(&body)
	if _, werr := zw.Write(raw); werr != nil {
		return apperr.Wrap(werr, "hostrun.errors.diff_snapshot_pack")
	}
	if cerr := zw.Close(); cerr != nil {
		return apperr.Wrap(cerr, "hostrun.errors.diff_snapshot_pack")
	}
	for try := 1; ; try++ {
		uctx, cancel := context.WithTimeout(ctx, diffUploadTimeout)
		err = j.r.client.DiffSnapshot(uctx, j.spec.ID, body.Bytes())
		cancel()
		var ce *callError
		// A refusal (the owner turned it off since the job was queued, a body the daemon rejects) is
		// final; a dropped connection or a busy daemon is worth another try.
		if err == nil || try >= diffUploadTries || asCallError(err, &ce) && ce.Status < http.StatusInternalServerError {
			break
		}
		log.Printf("[runner] %s", i18n.Log("hostrun.log.report_failed", "what", "diff", "job", j.spec.ID, "err", err))
		select {
		case <-ctx.Done():
			return err
		case <-time.After(reportBackoff * time.Duration(try)):
		}
	}
	return err
}
