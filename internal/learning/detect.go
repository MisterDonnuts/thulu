package learning

import (
	"crypto/sha256"
	"encoding/hex"
	"slices"
	"sort"
	"strings"
	"unicode"
)

const (
	fixWindow       = 5
	repeatThreshold = 3
	errorTailBytes  = 2048
	minBaselineRuns = 10
	knownOverlap    = 0.5
	minTerms        = 2
)

type Detector func(f *Facts) []Signal

var Detectors = []Detector{errorFixes, errorRepeats, failedEdits, questions, corrections, kickbacks, longExplorations, costOutliers, runnerCuts}

func Detect(f *Facts) []Signal {
	out := make([]Signal, 0, len(f.Runs)*len(Detectors))
	for _, d := range Detectors {
		out = append(out, d(f)...)
	}
	out = append(out, unusedKnowledge(f, out)...)
	kept := out[:0]
	for i := range out {
		s := &out[i]
		if !f.Since.IsZero() && !s.At.IsZero() && !s.At.After(f.Since) {
			continue
		}
		s.WorkspaceID, s.TaskID = f.WorkspaceID, f.TaskID
		if s.Weight == 0 {
			s.Weight = Weights[s.Type]
		}
		kept = append(kept, *s)
	}
	return kept
}

func runSignal(r *Run, t SignalType, st *Step) Signal {
	s := Signal{SessionID: r.SessionID, Agent: r.Agent, Stage: r.Stage, ProjectID: r.ProjectID, Type: t, At: r.Finished}
	if st != nil {
		s.Turn = st.Turn
		if !st.At.IsZero() {
			s.At = st.At
		}
	}
	return s
}

func head(input string) string {
	fields := strings.Fields(input)
	for len(fields) > 0 && (strings.Contains(fields[0], "=") || fields[0] == "sudo" || fields[0] == "cd" || fields[0] == "&&") {
		fields = fields[1:]
	}
	switch {
	case len(fields) == 0:
		return ""
	case len(fields) == 1 || strings.HasPrefix(fields[1], "-"):
		return fields[0]
	}
	return fields[0] + " " + fields[1]
}

func tail(s string) string {
	if len(s) <= errorTailBytes {
		return s
	}
	return strings.ToValidUTF8(s[len(s)-errorTailBytes:], "")
}

func fingerprint(parts ...string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(strings.Join(parts, "\x00"))))
	return hex.EncodeToString(sum[:8])
}

func errorFixes(f *Facts) []Signal {
	var out []Signal
	for ri := range f.Runs {
		r := &f.Runs[ri]
		fixed := map[int]bool{}
		for i := range r.Steps {
			st := &r.Steps[i]
			if !st.IsError || fixed[i] || head(st.Input) == "" {
				continue
			}
			if s, ok := fixOf(r, i, fixed); ok {
				out = append(out, s)
			}
		}
	}
	return out
}

func fixOf(r *Run, i int, fixed map[int]bool) (Signal, bool) {
	st := &r.Steps[i]
	h := head(st.Input)
	for j := i + 1; j < len(r.Steps) && j <= i+fixWindow; j++ {
		next := &r.Steps[j]
		if next.Tool != st.Tool || head(next.Input) != h {
			continue
		}
		if next.IsError {
			fixed[j] = true
			continue
		}
		s := runSignal(r, SignalErrorFix, next)
		s.Fingerprint = fingerprint(string(SignalErrorFix), st.Tool, h)
		s.Evidence = Evidence{Input: st.Input, Fix: next.Input, Error: tail(st.Result)}
		return s, true
	}
	return Signal{}, false
}

func errorRepeats(f *Facts) []Signal {
	var out []Signal
	for ri := range f.Runs {
		r := &f.Runs[ri]
		count := map[string]int{}
		last := map[string]*Step{}
		var order []string
		for i := range r.Steps {
			st := &r.Steps[i]
			if !st.IsError || strings.TrimSpace(st.Input) == "" {
				continue
			}
			k := st.Tool + "\x00" + st.Input
			if count[k] == 0 {
				order = append(order, k)
			}
			count[k]++
			last[k] = st
		}
		for _, k := range order {
			if count[k] < repeatThreshold {
				continue
			}
			st := last[k]
			s := runSignal(r, SignalErrorRepeat, st)
			s.Fingerprint = fingerprint(string(SignalErrorRepeat), st.Tool, head(st.Input))
			s.Evidence = Evidence{Input: st.Input, Error: tail(st.Result), Count: count[k]}
			out = append(out, s)
		}
	}
	return out
}

var editTools = []string{"Edit", "MultiEdit", "Write", "NotebookEdit", "apply_patch", "edit", "write"} //i18n:ignore engine tool names

func failedEdits(f *Facts) []Signal {
	var out []Signal
	for ri := range f.Runs {
		r := &f.Runs[ri]
		seen := map[string]bool{}
		for i := range r.Steps {
			st := &r.Steps[i]
			if !st.IsError || !slices.Contains(editTools, st.Tool) || seen[st.Input] {
				continue
			}
			seen[st.Input] = true
			s := runSignal(r, SignalEditFailed, st)
			s.Fingerprint = fingerprint(string(SignalEditFailed), st.Input)
			s.Evidence = Evidence{Files: []string{st.Input}, Error: tail(st.Result)}
			out = append(out, s)
		}
	}
	return out
}

func questions(f *Facts) []Signal {
	out := make([]Signal, 0, len(f.Questions))
	for i := range f.Questions {
		q := &f.Questions[i]
		out = append(out, Signal{
			Agent: q.Agent, Stage: q.Stage, Type: SignalQuestion, At: q.At,
			Fingerprint: fingerprint(string(SignalQuestion), normalize(q.Question)),
			Evidence:    Evidence{Text: q.Question + "\n→ " + q.Answer, Ref: q.ID},
		})
	}
	return out
}

func corrections(f *Facts) []Signal {
	out := make([]Signal, 0, len(f.Corrections))
	for i := range f.Corrections {
		c := &f.Corrections[i]
		out = append(out, Signal{
			Stage: c.Stage, Type: SignalHumanCorrection, At: c.At,
			Fingerprint: fingerprint(string(SignalHumanCorrection), normalize(c.Text)),
			Evidence:    Evidence{Text: c.Text, Ref: c.Ref},
		})
	}
	return out
}

func kickbacks(f *Facts) []Signal {
	var out []Signal
	for i := range f.Kickbacks {
		k := &f.Kickbacks[i]
		if !k.NextPassed {
			continue
		}
		out = append(out, Signal{
			Stage: k.From, Type: SignalGateKickback, At: k.At,
			Fingerprint: fingerprint(string(SignalGateKickback), k.From, normalize(k.Note)),
			Evidence:    Evidence{Text: k.Note, Where: k.From + " → " + k.To, Ref: k.Via},
		})
	}
	return out
}

var readTools = []string{"Read", "Grep", "Glob", "LS", "read", "grep", "glob", "list"} //i18n:ignore engine tool names

func Explored(r *Run) int {
	n := 0
	for i := range r.Steps {
		st := &r.Steps[i]
		if slices.Contains(editTools, st.Tool) {
			return n
		}
		if slices.Contains(readTools, st.Tool) {
			n++
		}
	}
	return n
}

func longExplorations(f *Facts) []Signal {
	var out []Signal
	for ri := range f.Runs {
		r := &f.Runs[ri]
		b, ok := f.Baselines[BaselineKey(r.Agent, r.Stage)]
		n := Explored(r)
		if !ok || b.Runs < minBaselineRuns || b.P90Explore == 0 || n <= b.P90Explore {
			continue
		}
		s := runSignal(r, SignalLongExploration, nil)
		s.Fingerprint = fingerprint(string(SignalLongExploration), r.Agent, r.Stage)
		s.Evidence = Evidence{Count: n, Limit: float64(b.P90Explore), Files: readFiles(r, 20)}
		out = append(out, s)
	}
	return out
}

func readFiles(r *Run, limit int) []string {
	var out []string
	for i := range r.Steps {
		st := &r.Steps[i]
		if slices.Contains(editTools, st.Tool) || len(out) >= limit {
			break
		}
		if slices.Contains(readTools, st.Tool) && st.Input != "" && !slices.Contains(out, st.Input) {
			out = append(out, st.Input)
		}
	}
	return out
}

func costOutliers(f *Facts) []Signal {
	var out []Signal
	for ri := range f.Runs {
		r := &f.Runs[ri]
		b, ok := f.Baselines[BaselineKey(r.Agent, r.Stage)]
		if !ok || b.Runs < minBaselineRuns || b.P90Cost <= 0 || r.CostUSD <= b.P90Cost {
			continue
		}
		s := runSignal(r, SignalCostOutlier, nil)
		s.Fingerprint = fingerprint(string(SignalCostOutlier), r.Agent, r.Stage)
		s.Evidence = Evidence{Value: r.CostUSD, Limit: b.P90Cost}
		out = append(out, s)
	}
	return out
}

func runnerCuts(f *Facts) []Signal {
	type key struct{ agent, stage, reason string }
	at := map[key]int{}
	var out []Signal
	for i := range f.Cuts {
		c := &f.Cuts[i]
		k := key{c.Agent, c.Stage, c.Reason}
		j, seen := at[k]
		if !seen {
			at[k] = len(out)
			out = append(out, Signal{
				Agent: c.Agent, Stage: c.Stage, Type: SignalRunnerCut,
				Fingerprint: fingerprint(string(SignalRunnerCut), c.Agent, c.Stage, c.Reason),
				Evidence:    Evidence{Ref: c.Reason},
			})
			j = at[k]
		}
		s := &out[j]
		s.Evidence.Count++
		s.Evidence.Text = c.Detail
		s.At = c.At
		s.Weight = Weights[SignalRunnerCut] * s.Evidence.Count
	}
	return out
}

func unusedKnowledge(f *Facts, found []Signal) []Signal {
	var out []Signal
	seen := map[string]bool{}
	for i := range found {
		s := &found[i]
		terms := Terms(s.Evidence.Text + " " + s.Evidence.Input + " " + s.Evidence.Fix + " " + strings.Join(s.Evidence.Files, " "))
		if len(terms) < minTerms {
			continue
		}
		for j := range f.Known {
			k := &f.Known[j]
			if k.Loaded || seen[k.Where+"|"+s.Fingerprint] || overlap(terms, Terms(k.Description+" "+k.Text)) < knownOverlap {
				continue
			}
			seen[k.Where+"|"+s.Fingerprint] = true
			u := Signal{
				SessionID: s.SessionID, Agent: s.Agent, Stage: s.Stage, ProjectID: s.ProjectID,
				Type: SignalUnusedKnowledge, At: s.At, Turn: s.Turn,
				Fingerprint: fingerprint(string(SignalUnusedKnowledge), k.Where, s.Fingerprint),
				Evidence:    Evidence{Where: k.Where, Text: k.Description, Ref: string(s.Type) + ":" + s.Fingerprint},
			}
			out = append(out, u)
		}
	}
	return out
}

var stop = map[string]bool{
	"the": true, "and": true, "for": true, "with": true, "this": true, "that": true, "from": true, "not": true,
	"are": true, "was": true, "you": true, "your": true, "have": true, "has": true, "but": true, "use": true,
	"los": true, "las": true, "del": true, "que": true, "con": true, "por": true, "para": true, "una": true,
	"run": true, "file": true, "error": true,
}

func Terms(text string) []string {
	split := strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '-' && r != '_' && r != '.' && r != '/'
	})
	set := map[string]bool{}
	for _, w := range split {
		w = strings.Trim(w, ".-/")
		if len(w) < 3 || stop[w] {
			continue
		}
		set[w] = true
	}
	out := make([]string, 0, len(set))
	for w := range set {
		out = append(out, w)
	}
	sort.Strings(out)
	return out
}

func overlap(terms, in []string) float64 {
	if len(terms) == 0 {
		return 0
	}
	n := 0
	for _, t := range terms {
		if _, ok := slices.BinarySearch(in, t); ok {
			n++
		}
	}
	return float64(n) / float64(len(terms))
}

func normalize(s string) string { return strings.Join(Terms(s), " ") }
