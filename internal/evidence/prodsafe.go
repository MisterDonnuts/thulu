package evidence

import (
	"encoding/json"
	"sort"
)

// Why a recording is or is not proposed as safe to replay against production.
const (
	ProdSafeReadOnly       = "read_only"
	ProdSafeWrites         = "writes"
	ProdSafeSideEffectStep = "side_effect_step"
	ProdSafeNotVerified    = "not_verified"
)

type ProdSafeVerdict struct {
	Safe bool           `json:"safe_for_prod"`
	Code string         `json:"code"`
	Args map[string]any `json:"args"`
}

// ProdSafe proposes whether a take may replay against production: a step marked side_effect (or a
// take marked changes_data) says no; then it must have passed at least once; then the passed runs
// must have written nothing.
func ProdSafe(take json.RawMessage, runs []*Run) ProdSafeVerdict {
	if v, ok := sideEffectVerdict(parseTakeSteps(take)); ok {
		return v
	}
	counts, passed := passedWrites(runs)
	if !passed {
		return ProdSafeVerdict{Code: ProdSafeNotVerified, Args: map[string]any{}}
	}
	if len(counts) == 0 {
		return ProdSafeVerdict{Safe: true, Code: ProdSafeReadOnly, Args: map[string]any{}}
	}
	keys := make([]writeKey, 0, len(counts))
	for k := range counts {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		if counts[keys[i]] != counts[keys[j]] {
			return counts[keys[i]] > counts[keys[j]]
		}
		if keys[i].method != keys[j].method {
			return keys[i].method < keys[j].method
		}
		return keys[i].path < keys[j].path
	})
	return ProdSafeVerdict{Code: ProdSafeWrites, Args: map[string]any{
		"method": keys[0].method, "path": keys[0].path, "more": len(keys) - 1,
	}}
}

// sideEffectVerdict says no when a step is marked side_effect or the take changes_data.
func sideEffectVerdict(t takeSteps) (ProdSafeVerdict, bool) {
	for _, st := range t.Steps {
		if st.SideEffect {
			label := st.Label
			if label == "" {
				label = st.Kind
			}
			return ProdSafeVerdict{Code: ProdSafeSideEffectStep, Args: map[string]any{"label": label}}, true
		}
	}
	if t.ChangesData {
		return ProdSafeVerdict{Code: ProdSafeSideEffectStep, Args: map[string]any{"label": t.Title}}, true
	}
	return ProdSafeVerdict{}, false
}

type writeKey struct{ method, path string }

// passedWrites sums the writes of the passed runs; passed says whether any run passed.
func passedWrites(runs []*Run) (counts map[writeKey]int, passed bool) {
	counts = map[writeKey]int{}
	for _, r := range runs {
		if r == nil || r.Outcome != OutcomePass {
			continue
		}
		passed = true
		for _, w := range r.Writes {
			n := w.Count
			if n < 1 {
				n = 1
			}
			counts[writeKey{w.Method, w.Path}] += n
		}
	}
	return counts, passed
}
