package runner

import (
	"strconv"
	"strings"
)

type ProjectHead struct {
	ProjectID       string     `json:"project_id"`
	Commit          string     `json:"commit"`
	Tree            string     `json:"tree"`
	ReturnDiff      []DiffStat `json:"return_diff,omitempty"`
	ReturnDiffError string     `json:"return_diff_error,omitempty"`
}

type DiffStat struct {
	Path    string `json:"path"`
	Added   int    `json:"added"`
	Deleted int    `json:"deleted"`
}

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

func numstatCount(v string) int {
	n, err := strconv.Atoi(strings.TrimSpace(v))
	if err != nil || n < 0 {
		return 0
	}
	return n
}
