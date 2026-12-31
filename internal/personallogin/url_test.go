package personallogin

import (
	"strings"
	"testing"
)

func loginTerm(url string) string {
	return "Opening browser to sign in…\r\nIf the browser didn't open, visit:\r\n" +
		"\x1b]8;;" + url + "\x07\x1b[94m" + url + "\x1b[39m\x1b]8;;\x07\r\nPaste code here if prompted > "
}

const claudeURL = "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e" +
	"&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback" +
	"&scope=user%3Ainference&code_challenge=abc&code_challenge_method=S256&state=xyz"

const claudeShortURL = "https://claude.ai/oauth/authorize?z-Aaa0bBbCcC1dDdEeE2fFf-GgG3hHhIiI_4jJj"

func TestAuthorizationURL(t *testing.T) {
	for _, url := range []string{claudeURL, claudeShortURL} {
		term := loginTerm(url)
		if got := AuthorizationURL([]byte(term)); got != url {
			t.Errorf("url =\n%s\nwant\n%s", got, url)
		}
		for i := range term {
			if got := AuthorizationURL([]byte(term[:i])); got != "" && got != url {
				t.Fatalf("the first %d bytes gave %q", i, got)
			}
		}
	}
	for _, out := range []string{
		"Welcome! Docs at https://docs.claude.com/en/docs\r\n",
		"visit http://claude.com/cai/oauth/authorize?state=x\r\n",
		"visit https://claude.com/cai/oauth/authorize\r\n",
		"",
	} {
		if got := AuthorizationURL([]byte(out)); got != "" {
			t.Errorf("%q gave %q", out, got)
		}
	}
}

func TestVolumeName(t *testing.T) {
	if got := VolumeName("claude-code", "u_1a2b"); got != "octopus-login-claude-code-u_1a2b" {
		t.Errorf("name = %q", got)
	}
	a, b := VolumeName("claude-code", "a@b"), VolumeName("claude-code", "a#b")
	if a == b || strings.ContainsAny(a, "@#") {
		t.Errorf("unsafe ids gave %q and %q", a, b)
	}
}
