// Package gatesprofile is the file and env vars that carry a project's quality-gate profile to
// thulu-gates; images/runtime/thulu-gates/README.md documents the format the CLI reads.
package gatesprofile

import "encoding/json"

const (
	Env      = "THULU_GATES_PROFILE"
	CacheEnv = "THULU_GATES_CACHE"
	HomeEnv  = "THULU_GATES_HOME"
)

func File(byName map[string]string) []byte {
	entries := map[string]json.RawMessage{}
	for name, profile := range byName {
		if profile != "" && json.Valid([]byte(profile)) {
			entries[name] = json.RawMessage(profile)
		}
	}
	if len(entries) == 0 {
		return nil
	}
	out, err := json.Marshal(map[string]any{"schema": 1, "projects": entries})
	if err != nil {
		return nil
	}
	return out
}
