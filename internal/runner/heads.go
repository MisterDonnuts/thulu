package runner

import (
	"strconv"
	"strings"
)

// What a run left on each project, for the stage passes the daemon keeps (task.StagePass): the
// daemon has no copy of a machine's code, so the runner reads it at the run's end and sends it with
// FinishRequest.Heads. A runner that predates this sends nothing and the stage's pass carries no
// commit, which reads as "not seen" wherever a commit is compared.

// ProjectHead is one project's branch at the end of a run.
type ProjectHead struct {
	ProjectID string `json:"project_id"`
	Commit    string `json:"commit"`
	// The tree of Commit: two commits with the same tree are the same code (a squash, an amend of
	// the message).
	Tree string `json:"tree"`
	// With JobSpec.ReturnBase for the project: what Commit changes against that base, so the daemon
	// can tell a quick fix from a change that grew.
	ReturnDiff []DiffStat `json:"return_diff,omitempty"`
	// Why ReturnDiff could not be read (the base is gone after a rebase); empty when it was.
	ReturnDiffError string `json:"return_diff_error,omitempty"`
}

// DiffStat is one path of a diff, as `git diff --numstat` counts it; a binary file counts no lines.
type DiffStat struct {
	Path    string `json:"path"`
	Added   int    `json:"added"`
	Deleted int    `json:"deleted"`
}

// ParseNumstat reads `git diff --numstat -z --no-renames`: "<added>\t<deleted>\t<path>" per NUL.
func ParseNumstat(raw string) []DiffStat {
	var out []DiffStat
	for _, rec := range strings.Split(raw, "\x00") {
		added, rest, ok := strings.Cut(rec, "\t")
		if !ok {
			continue
		}
		deleted, path, ok := strings.Cut(rest, "\t")
		if !ok || path == "" {
			continue
		}
		out = append(out, DiffStat{Path: path, Added: numstatCount(added), Deleted: numstatCount(deleted)})
	}
	return out
}

// "-" (a binary file) and anything else that is not a count read as no lines.
func numstatCount(v string) int {
	n, err := strconv.Atoi(strings.TrimSpace(v))
	if err != nil || n < 0 {
		return 0
	}
	return n
}
