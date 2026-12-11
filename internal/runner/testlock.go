package runner

import (
	"path"
	"strings"
)

const LockedTestsFile = "locked-tests.txt"

type TestLock struct {
	Lock  []string            `json:"lock,omitempty"`
	Check map[string][]string `json:"check,omitempty"`
}

type TestFiles struct {
	ProjectID string            `json:"project_id"`
	Head      string            `json:"head"`
	Checked   []string          `json:"checked,omitempty"`
	Blobs     map[string]string `json:"blobs,omitempty"`
	Changed   []string          `json:"changed,omitempty"`
	Base      map[string]string `json:"base,omitempty"`
	Listed    map[string]string `json:"listed,omitempty"`
}

func CleanLockedPath(line string) string {
	line = strings.TrimSpace(line)
	if line == "" || strings.HasPrefix(line, "#") {
		return ""
	}
	p := path.Clean(strings.ReplaceAll(line, `\`, "/"))
	if path.IsAbs(p) || p == "." || p == ".." || strings.HasPrefix(p, "../") || strings.ContainsRune(p, 0) {
		return ""
	}
	return p
}
