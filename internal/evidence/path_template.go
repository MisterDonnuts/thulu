package evidence

import (
	"regexp"
	"strings"
)

var idSegment = regexp.MustCompile(`^(\d+|[0-9a-fA-F]{8,}|[0-9a-fA-F-]{32,36}|[A-Za-z0-9_-]*\d[A-Za-z0-9_-]{11,})$`)

func PathTemplate(path string) string {
	segs := strings.Split(strings.TrimRight(path, "/"), "/")
	for i, s := range segs {
		if idSegment.MatchString(s) {
			segs[i] = ":id"
		}
	}
	out := strings.Join(segs, "/")
	if out == "" {
		return "/"
	}
	return out
}

func PathMatches(template, path string) bool {
	want := strings.Split(strings.Trim(template, "/"), "/")
	got := strings.Split(strings.Trim(path, "/"), "/")
	if len(want) != len(got) {
		return false
	}
	for i, w := range want {
		wild := w == "*" || strings.HasPrefix(w, ":") || (strings.HasPrefix(w, "{") && strings.HasSuffix(w, "}"))
		if !wild && w != got[i] {
			return false
		}
	}
	return true
}

func FlowsAt(flows []Flow, rawURL string) []Flow {
	path := gotoPath(rawURL)
	var here, anywhere []Flow
	for i := range flows {
		switch {
		case flows[i].StartPath == "":
			anywhere = append(anywhere, flows[i])
		case PathMatches(flows[i].StartPath, path):
			here = append(here, flows[i])
		}
	}
	return append(here, anywhere...)
}
