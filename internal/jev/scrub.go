package jev

import (
	"bytes"
	"encoding/json"
	"sort"
	"strings"
)

const scrubMinLen = 3

func Scrub(req *Request, secrets map[string]string) (int, error) {
	type pair struct{ name, value string }
	var list []pair
	for name, v := range secrets {
		if len(v) >= scrubMinLen {
			list = append(list, pair{name, v})
		}
	}
	if len(list) == 0 {
		return 0, nil
	}
	sort.Slice(list, func(i, j int) bool { return len(list[i].value) > len(list[j].value) })
	n := 0
	replace := func(s string) string {
		for _, p := range list {
			if c := strings.Count(s, p.value); c > 0 {
				n += c
				s = strings.ReplaceAll(s, p.value, "<secret "+p.name+">") //i18n:ignore placeholder Jev reads
			}
		}
		return s
	}
	for _, raw := range []*json.RawMessage{&req.State, &req.Questions} {
		var v any
		if err := json.Unmarshal(*raw, &v); err != nil {
			return 0, err
		}
		var buf bytes.Buffer
		enc := json.NewEncoder(&buf)
		enc.SetEscapeHTML(false)
		if err := enc.Encode(walk(v, replace)); err != nil {
			return 0, err
		}
		*raw = bytes.TrimSpace(buf.Bytes())
	}
	return n, nil
}

func walk(v any, f func(string) string) any {
	switch t := v.(type) {
	case string:
		return f(t)
	case []any:
		for i := range t {
			t[i] = walk(t[i], f)
		}
	case map[string]any:
		out := make(map[string]any, len(t))
		for k, x := range t {
			out[f(k)] = walk(x, f)
		}
		return out
	}
	return v
}
