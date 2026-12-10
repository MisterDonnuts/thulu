package agentscripts

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// hookRepo is a repository with a commit-msg hook of its own in hooksDir (relative to the
// repository; "" is .git/hooks) that records the message it saw.
func hookRepo(t *testing.T, hooksDir string) (repo, seen string) {
	t.Helper()
	repo = t.TempDir()
	seen = filepath.Join(t.TempDir(), "seen")
	git(t, repo, "init", "-q", "-b", "main")
	git(t, repo, "config", "user.name", "Dev")
	git(t, repo, "config", "user.email", "dev@example.com")
	dir := filepath.Join(repo, ".git", "hooks")
	if hooksDir != "" {
		git(t, repo, "config", "core.hooksPath", hooksDir)
		dir = filepath.Join(repo, hooksDir)
	}
	writeFile(t, filepath.Join(dir, "commit-msg"), "#!/bin/sh\ncat \"$1\" > '"+seen+"'\n")
	if err := os.Chmod(filepath.Join(dir, "commit-msg"), 0o755); err != nil {
		t.Fatal(err)
	}
	return repo, seen
}

func git(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "GIT_CONFIG_NOSYSTEM=1", "GIT_TERMINAL_PROMPT=0")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return string(out)
}

// commitInRun sources commit-hooks.sh the way the entrypoint does and commits msg in repo.
func commitInRun(t *testing.T, repo, msg string) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not on PATH")
	}
	script := "set -euo pipefail; source " + filepath.Join(snippetsDir(t), "commit-hooks.sh") + " || true\n" +
		"cd " + repo + " && echo x >> file && git add file && git commit -q -F -"
	cmd := exec.Command(bashOrSkip(t), "-c", script)
	cmd.Env = append(os.Environ(), "OCTOPUS_ROOT="+filepath.Dir(snippetsDir(t)), "OCTOPUS_TMP="+t.TempDir(),
		"GIT_CONFIG_NOSYSTEM=1", "GIT_TERMINAL_PROMPT=0", "GIT_CONFIG_COUNT=")
	cmd.Stdin = strings.NewReader(msg)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("commit: %v\n%s", err, out)
	}
}

const signedMessage = `fix: totals round to cents

Rounds once, at the end.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
co-authored-by: Someone <a@b.c>
Claude-Session: https://claude.ai/code/session_x
🤖 Generated with [Claude Code](https://claude.com/claude-code)
`

const cleanMessage = "fix: totals round to cents\n\nRounds once, at the end.\n"

// The lines that credit the engine leave the run's commits, the repository's own commit-msg hook
// still runs (after them), and the repository's config is left as it was.
func TestCommitHooksStripTheEngineTrailers(t *testing.T) {
	for _, c := range []struct{ name, hooksDir string }{
		{"hooks in .git/hooks", ""},
		{"hooks under core.hooksPath", ".husky"},
	} {
		t.Run(c.name, func(t *testing.T) {
			repo, seen := hookRepo(t, c.hooksDir)
			before := git(t, repo, "config", "--local", "--list")

			commitInRun(t, repo, signedMessage)

			if got := git(t, repo, "log", "-1", "--format=%B"); strings.TrimRight(got, "\n") != strings.TrimRight(cleanMessage, "\n") {
				t.Errorf("message = %q, want %q", got, cleanMessage)
			}
			b, err := os.ReadFile(seen)
			if err != nil {
				t.Fatalf("the repository's own commit-msg hook did not run: %v", err)
			}
			if strings.Contains(string(b), "Claude-Session") {
				t.Errorf("the repository's hook saw %q, want the message without the trailers", b)
			}
			if after := git(t, repo, "config", "--local", "--list"); after != before {
				t.Errorf("repository config changed:\n%s\nwant\n%s", after, before)
			}
		})
	}
}

// A message without those lines goes through untouched, trailers of its own included.
func TestCommitHooksKeepOtherTrailers(t *testing.T) {
	repo, _ := hookRepo(t, "")
	msg := "feat: export\n\nReviewed-by: Ana <ana@example.com>\nRefs: ABC-123\n"
	commitInRun(t, repo, msg)
	if got := git(t, repo, "log", "-1", "--format=%B"); strings.TrimRight(got, "\n") != strings.TrimRight(msg, "\n") {
		t.Errorf("message = %q, want %q", got, msg)
	}
}
