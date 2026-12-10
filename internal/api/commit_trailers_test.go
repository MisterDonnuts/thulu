package api

import "testing"

func TestStripEngineTrailers(t *testing.T) {
	for _, c := range []struct{ name, in, want string }{
		{"engine lines", "fix: totals\n\nRounds once.\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n" +
			"co-authored-by: x <y@z>\nClaude-Session: https://claude.ai/code/session_x\n" +
			"🤖 Generated with [Claude Code](https://claude.com/claude-code)\n", "fix: totals\n\nRounds once."},
		{"other trailers stay", "feat: export\n\nReviewed-by: Ana <ana@example.com>", "feat: export\n\nReviewed-by: Ana <ana@example.com>"},
		{"only trailers", "Claude-Session: x\n", ""},
	} {
		if got := stripEngineTrailers(c.in); got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
}
