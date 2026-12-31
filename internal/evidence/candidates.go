package evidence

import (
	"encoding/json"
	"net/url"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

const (
	SuggestAdd       = "add"
	SuggestMerge     = "merge"
	SuggestAddMerged = "add_merged"
	SuggestDiscard   = "discard"
	SuggestBlocked   = "blocked"
)

const (
	CandidatePending   = "pending"
	CandidateApproved  = "approved"
	CandidateMerged    = "merged"
	CandidateDiscarded = "discarded"
	CandidateExpired   = "expired"
)

const (
	MainPending = "pending"
	MainPass    = "pass"
	MainFail    = "fail"
	MainNotRun  = "not_run"
)

const (
	ReasonMainPassed      = "main_passed"
	ReasonMainFailed      = "main_failed"
	ReasonMainNotRun      = "main_not_run"
	ReasonMainPending     = "main_pending"
	ReasonSameAsLibrary   = "same_as_library"
	ReasonExtendsLibrary  = "extends_library"
	ReasonSameAsCandidate = "same_as_candidate"
	ReasonPairSameSteps   = "pair_same_steps"
	ReasonNoRecording     = "no_recording"
)

const (
	MainWhyNoSandbox          = "no_sandbox"
	MainWhyNotMerged          = "not_merged"
	MainWhySandboxFailed      = "sandbox_failed"
	MainWhyNoInitScript       = ReasonNoInitScript
	MainWhyNoPreviewPort      = ReasonNoPreviewPort
	MainWhySandboxUnavailable = ReasonSandboxUnavailable
)

const (
	duplicateThreshold = 0.85
	candidateTTL       = 30 * 24 * time.Hour
)

type CandidateSource struct {
	WorkspaceID   string
	ProjectID     string
	TaskID        string
	TestCaseID    string
	TestCaseKey   string
	Title         string
	Description   string
	Steps         string
	Expected      string
	Priority      string
	Position      int
	LibraryCaseID string
	Runs          []SourceRun
	Take          json.RawMessage
	MergedAt      *time.Time
}

type SourceRun struct {
	Verdict string
	RanAt   time.Time
	HasTake bool
}

func ClassifySource(src CandidateSource) (eligible bool, suggestion, reasonCode string) {
	if len(src.Runs) == 0 {
		return false, "", ""
	}
	runs := append([]SourceRun(nil), src.Runs...)
	sort.SliceStable(runs, func(i, j int) bool { return runs[i].RanAt.After(runs[j].RanAt) })
	latest := ""
	for _, r := range runs {
		if r.Verdict != "waived" {
			latest = r.Verdict
			break
		}
	}
	if latest == "fail" {
		return false, "", ""
	}
	if latest == "pass" && len(src.Take) > 0 {
		return true, SuggestAdd, ""
	}
	return true, SuggestBlocked, ReasonNoRecording
}

func noRecordingWhy(src CandidateSource) string {
	runs := append([]SourceRun(nil), src.Runs...)
	sort.SliceStable(runs, func(i, j int) bool { return runs[i].RanAt.After(runs[j].RanAt) })
	for _, r := range runs {
		switch r.Verdict {
		case "waived":
			continue
		case "blocked":
			return "blocked"
		}
		return "no_take"
	}
	return "waived"
}

var signedKinds = map[string]bool{"click": true, "fill": true, "type": true, "select": true, "check": true,
	"hover": true, "press": true}

func collapse(s string) string { return strings.ToLower(strings.Join(strings.Fields(s), " ")) }

func gotoPath(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return raw
	}
	p := u.Path
	if p == "" {
		p = "/"
	}
	return p
}

func stepSig(st rawStep) string {
	switch {
	case st.Kind == "goto":
		return "goto|" + gotoPath(st.URL)
	case st.Kind == "use":
		return "use|" + collapse(st.Flow)
	case signedKinds[st.Kind]:
		target := st.Target
		if target == "" {
			target = st.Key
		}
		return st.Kind + "|" + collapse(target)
	}
	return ""
}

func StepSignature(take json.RawMessage) []string {
	out := []string{}
	steps := parseRawSteps(take)
	for i := range steps {
		if sig := stepSig(steps[i]); sig != "" {
			out = append(out, sig)
		}
	}
	return out
}

func Similarity(a, b []string) float64 {
	if len(a)+len(b) == 0 {
		return 0
	}
	prev := make([]int, len(b)+1)
	cur := make([]int, len(b)+1)
	for i := 1; i <= len(a); i++ {
		for j := 1; j <= len(b); j++ {
			switch {
			case a[i-1] == b[j-1]:
				cur[j] = prev[j-1] + 1
			case prev[j] >= cur[j-1]:
				cur[j] = prev[j]
			default:
				cur[j] = cur[j-1]
			}
		}
		prev, cur = cur, prev
	}
	return 2 * float64(prev[len(b)]) / float64(len(a)+len(b))
}

func similar(a, b []string) (float64, bool) {
	if len(a) < 2 || len(b) < 2 {
		return 0, false
	}
	sim := Similarity(a, b)
	return sim, sim >= duplicateThreshold
}

func verifyCount(take json.RawMessage) int {
	n := 0
	steps := parseRawSteps(take)
	for i := range steps {
		if steps[i].Kind == "verify" || steps[i].Kind == "a11y" {
			n++
		}
	}
	return n
}

func MergeTakes(primary, secondary json.RawMessage) (json.RawMessage, []string, error) {
	p, pSteps, err := decodeTake(primary)
	if err != nil {
		return nil, nil, err
	}
	_, sSteps, err := decodeTake(secondary)
	if err != nil {
		return nil, nil, err
	}
	cases := checkedCases(pSteps)
	dropped := []string{}
	lastSig := ""
	for _, raw := range sSteps {
		st := parseStep(raw)
		if sig := stepSig(st); sig != "" {
			lastSig = sig
			continue
		}
		if st.Kind != "verify" || (st.Case != "" && cases[collapse(st.Case)]) {
			continue
		}
		at := lastStepWithSig(pSteps, lastSig)
		if at < 0 {
			dropped = append(dropped, verifyLabel(&st))
			continue
		}
		pSteps = insertAfterChecks(pSteps, at, raw)
		if st.Case != "" {
			cases[collapse(st.Case)] = true
		}
	}
	out, err := encodeTake(p, pSteps)
	if err != nil {
		return nil, nil, err
	}
	return out, dropped, nil
}

func checkedCases(steps []json.RawMessage) map[string]bool {
	cases := map[string]bool{}
	for _, raw := range steps {
		if st := parseStep(raw); st.Kind == "verify" && st.Case != "" {
			cases[collapse(st.Case)] = true
		}
	}
	return cases
}

func verifyLabel(st *rawStep) string {
	if st.Label != "" {
		return st.Label
	}
	return st.Case
}

func decodeTake(take json.RawMessage) (map[string]json.RawMessage, []json.RawMessage, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(take, &fields); err != nil {
		return nil, nil, apperr.Invalid("evidence.errors.take_not_json")
	}
	var steps []json.RawMessage
	if err := json.Unmarshal(fields["steps"], &steps); err != nil {
		return nil, nil, apperr.Invalid("evidence.errors.take_not_json")
	}
	return fields, steps, nil
}

func parseStep(raw json.RawMessage) rawStep {
	var st rawStep
	if json.Unmarshal(raw, &st) != nil {
		return rawStep{}
	}
	return st
}

func lastStepWithSig(steps []json.RawMessage, sig string) int {
	at := -1
	if sig == "" {
		return at
	}
	for i, raw := range steps {
		if stepSig(parseStep(raw)) == sig {
			at = i
		}
	}
	return at
}

func insertAfterChecks(steps []json.RawMessage, at int, raw json.RawMessage) []json.RawMessage {
	ins := at + 1
	for ins < len(steps) && foldedKinds[parseStep(steps[ins]).Kind] {
		ins++
	}
	return append(steps[:ins], append([]json.RawMessage{raw}, steps[ins:]...)...)
}

func titleWords(s string) map[string]bool {
	out := map[string]bool{}
	for _, w := range strings.FieldsFunc(strings.ToLower(foldAccents(s)), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) {
		if len([]rune(w)) >= 4 {
			out[w] = true
		}
	}
	return out
}

var accentFolder = func() *strings.Replacer {
	from, to := []rune(accentFrom), []rune(accentTo)
	pairs := make([]string, 0, 2*len(from))
	for i := range from {
		pairs = append(pairs, string(from[i]), string(to[i]))
	}
	return strings.NewReplacer(pairs...)
}()

func foldAccents(s string) string { return accentFolder.Replace(s) }
