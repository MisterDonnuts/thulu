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

// What Por revisar suggests for a task test case.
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

// Reason codes the UI translates.
const (
	ReasonMainPassed      = "main_passed"
	ReasonMainFailed      = "main_failed"
	ReasonMainNotRun      = "main_not_run"
	ReasonMainPending     = "main_pending"
	ReasonSameAsLibrary   = "same_as_library"
	ReasonSameAsCandidate = "same_as_candidate"
	ReasonPairSameSteps   = "pair_same_steps"
	ReasonNoRecording     = "no_recording"
)

// Why main verification did not run. A project whose Sandbox exists but cannot start says why in
// the words its Entornos card uses (SandboxInfo.Reason).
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

// A task test case as candidate generation sees it.
type CandidateSource struct {
	WorkspaceID string
	ProjectID   string
	TaskID      string
	TestCaseID  string
	TestCaseKey string
	Title       string
	Description string
	Steps       string
	Expected    string
	Priority    string
	Position    int
	Runs        []SourceRun
	// The newest valid take of the test case's runs; nil when none.
	Take     json.RawMessage
	MergedAt *time.Time
}

type SourceRun struct {
	Verdict string
	RanAt   time.Time
	HasTake bool
}

// ClassifySource: no runs or a latest real verdict of fail → not a candidate; a pass with a take →
// add; anything else (waived, blocked, a pass without a take) → blocked, no recording.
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

// noRecordingWhy says why a blocked candidate has no recording.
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
	case signedKinds[st.Kind]:
		target := st.Target
		if target == "" {
			target = st.Key
		}
		return st.Kind + "|" + collapse(target)
	}
	return ""
}

// StepSignature: what a take does, without values, hosts or queries.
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

// Similarity is 2*LCS / (len(a)+len(b)).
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

// MergeTakes puts each verify of the secondary after the primary step that matches the action the
// verify followed. A verify whose case the primary already checks is skipped; one with no matching
// action is returned as dropped.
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
	steps, err := json.Marshal(pSteps)
	if err != nil {
		return nil, nil, apperr.Wrap(err, "evidence.errors.take_not_json")
	}
	p["steps"] = steps
	out, err := json.Marshal(p)
	if err != nil {
		return nil, nil, apperr.Wrap(err, "evidence.errors.take_not_json")
	}
	return out, dropped, nil
}

// checkedCases: the cases the take's verify steps check, collapsed.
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

// decodeTake splits a take into its top-level fields and its raw steps.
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

// parseStep reads one raw step; a step that does not parse reads as the zero step (no kind).
func parseStep(raw json.RawMessage) rawStep {
	var st rawStep
	if json.Unmarshal(raw, &st) != nil {
		return rawStep{}
	}
	return st
}

// lastStepWithSig: index of the last step whose signature is sig, -1 when none is or sig is empty.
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

// insertAfterChecks puts raw after steps[at] and the checks already following it.
func insertAfterChecks(steps []json.RawMessage, at int, raw json.RawMessage) []json.RawMessage {
	ins := at + 1
	for ins < len(steps) && foldedKinds[parseStep(steps[ins]).Kind] {
		ins++
	}
	return append(steps[:ins], append([]json.RawMessage{raw}, steps[ins:]...)...)
}

// titleWords: words of four letters or more, lowercased.
func titleWords(s string) map[string]bool {
	out := map[string]bool{}
	for _, w := range strings.FieldsFunc(strings.ToLower(s), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) {
		if len([]rune(w)) >= 4 {
			out[w] = true
		}
	}
	return out
}
