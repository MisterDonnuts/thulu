package gatesprofile

import "encoding/json"

const (
	Env      = "THULU_GATES_PROFILE"
	CacheEnv = "THULU_GATES_CACHE"
	HomeEnv  = "THULU_GATES_HOME"
)

const baseBranchKey = "base_branch"

func WithBase(profile []byte, branch string) []byte {
	doc := map[string]json.RawMessage{}
	if len(profile) > 0 {
		if err := json.Unmarshal(profile, &doc); err != nil || doc == nil {
			return profile
		}
	}
	name, err := json.Marshal(branch)
	if err != nil {
		return profile
	}
	doc[baseBranchKey] = name
	out, err := json.Marshal(doc)
	if err != nil {
		return profile
	}
	return out
}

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
