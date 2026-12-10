package hostrun

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func gitT(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@x", "GIT_COMMITTER_NAME=t",
		"GIT_COMMITTER_EMAIL=t@x", "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return string(out)
}

func TestProjectHeadReadsCommitTreeAndReturnDiff(t *testing.T) {
	dir := t.TempDir()
	gitT(t, dir, "init", "-q")
	write := func(name, body string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("a.go", "package a\n")
	gitT(t, dir, "add", "-A")
	gitT(t, dir, "commit", "-qm", "base")
	base := trimNL(gitT(t, dir, "rev-parse", "HEAD"))
	write("a.go", "package a\n\nfunc A() {}\n")
	write("a_test.go", "package a\n")
	gitT(t, dir, "add", "-A")
	gitT(t, dir, "commit", "-qm", "fix")

	h, err := projectHead(t.Context(), dir, "p1", base)
	if err != nil {
		t.Fatal(err)
	}
	if h.Commit == "" || h.Commit == base || h.Tree == "" || h.ReturnDiffError != "" {
		t.Fatalf("head = %+v", h)
	}
	if len(h.ReturnDiff) != 2 || h.ReturnDiff[0].Path != "a.go" || h.ReturnDiff[0].Added != 2 {
		t.Fatalf("return diff = %+v", h.ReturnDiff)
	}

	gone, err := projectHead(t.Context(), dir, "p1", "0000000000000000000000000000000000000000")
	if err != nil || gone.ReturnDiffError == "" {
		t.Fatalf("a base that is gone: %+v %v", gone, err)
	}
}

func trimNL(s string) string {
	for len(s) > 0 && (s[len(s)-1] == '\n' || s[len(s)-1] == '\r') {
		s = s[:len(s)-1]
	}
	return s
}
