package personallogin

import (
	"net/url"
	"regexp"
)

var (
	oscSeq   = regexp.MustCompile("\x1b\\][^\x07\x1b]*(?:\x07|\x1b\\\\)")
	csiSeq   = regexp.MustCompile(`\x1b\[[0-9;?]*[\x20-\x2f]*[\x40-\x7e]`)
	httpsURL = regexp.MustCompile(`https://[^"'<>\x00-\x20\x7f]+`)
)

func AuthorizationURL(term []byte) string {
	text := csiSeq.ReplaceAll(oscSeq.ReplaceAll(term, nil), nil)
	for _, at := range httpsURL.FindAllIndex(text, -1) {
		if at[1] == len(text) {
			continue
		}
		u, err := url.Parse(string(text[at[0]:at[1]]))
		if err != nil || u.Scheme != "https" || u.Host == "" {
			continue
		}
		if authorizePath.MatchString(u.Path) && u.RawQuery != "" {
			return u.String()
		}
	}
	return ""
}

var authorizePath = regexp.MustCompile(`/oauth/authorize$`)
