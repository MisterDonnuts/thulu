package evidence

import (
	"context"
	"encoding/json"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

const (
	minFlowSteps   = 2
	maxFlowWindow  = 12
	minFlowTakes   = 2
	maxProposals   = 10
	maxFlowNameLen = 60
)

var valueKinds = map[string]bool{"fill": true, "type": true, "select": true}

type signedStep struct {
	sig string
	raw json.RawMessage
	at  int
}

type occurrence struct {
	take, start int
}

type window struct {
	sig  []string
	occ  []occurrence
	seen map[int]bool
}

type flowProposal struct {
	Name      string
	StartPath string
	Params    []string
	Steps     []json.RawMessage
	SeenIn    int
	sig       []string
}

func signedSteps(steps []json.RawMessage) []signedStep {
	var out []signedStep
	for i, raw := range steps {
		if sig := stepSig(parseStep(raw)); sig != "" {
			out = append(out, signedStep{sig: sig, raw: raw, at: i})
		}
	}
	return out
}

func induceFlows(takes [][]json.RawMessage, known [][]string, taken map[string]bool) []flowProposal {
	signed := make([][]signedStep, len(takes))
	for i := range takes {
		signed[i] = signedSteps(takes[i])
	}
	var out []flowProposal
	accepted := append([][]string{}, known...)
	for _, w := range sharedWindows(signed) {
		if coveredBy(w.sig, accepted) {
			continue
		}
		p := buildProposal(w, signed, takes, taken)
		taken[p.Name] = true
		accepted = append(accepted, w.sig)
		out = append(out, p)
		if len(out) == maxProposals {
			break
		}
	}
	return out
}

func sharedWindows(signed [][]signedStep) []*window {
	byKey := map[string]*window{}
	for ti, seq := range signed {
		for n := minFlowSteps; n <= maxFlowWindow && n <= len(seq); n++ {
			for start := 0; start+n <= len(seq); start++ {
				addOccurrence(byKey, seq[start:start+n], occurrence{take: ti, start: start})
			}
		}
	}
	var out []*window
	for _, w := range byKey {
		if len(w.seen) >= minFlowTakes {
			out = append(out, w)
		}
	}
	sort.Slice(out, func(i, j int) bool { return before(out[i], out[j]) })
	return out
}

func addOccurrence(byKey map[string]*window, run []signedStep, at occurrence) {
	sig := make([]string, len(run))
	for k := range run {
		sig[k] = run[k].sig
	}
	key := strings.Join(sig, "\x00")
	w := byKey[key]
	if w == nil {
		w = &window{sig: sig, seen: map[int]bool{}}
		byKey[key] = w
	}
	if !w.seen[at.take] {
		w.seen[at.take] = true
		w.occ = append(w.occ, at)
	}
}

func before(a, b *window) bool {
	if len(a.sig) != len(b.sig) {
		return len(a.sig) > len(b.sig)
	}
	if len(a.seen) != len(b.seen) {
		return len(a.seen) > len(b.seen)
	}
	return strings.Join(a.sig, "\x00") < strings.Join(b.sig, "\x00")
}

func coveredBy(sig []string, accepted [][]string) bool {
	for _, a := range accepted {
		if containsRun(a, sig) {
			return true
		}
	}
	return false
}

func containsRun(outer, inner []string) bool {
	for i := 0; i+len(inner) <= len(outer); i++ {
		match := true
		for k := range inner {
			if outer[i+k] != inner[k] {
				match = false
				break
			}
		}
		if match {
			return true
		}
	}
	return false
}

func buildProposal(w *window, signed [][]signedStep, takes [][]json.RawMessage, taken map[string]bool) flowProposal {
	first := w.occ[0]
	steps := make([]json.RawMessage, len(w.sig))
	var params []string
	for k := range w.sig {
		raw := signed[first.take][first.start+k].raw
		st := parseStep(raw)
		if valueKinds[st.Kind] && valuesDiffer(w, signed, k) {
			name := uniqueParam(paramName(st.Target), params)
			params = append(params, name)
			raw = withValue(raw, "{{"+name+"}}")
		}
		steps[k] = raw
	}
	return flowProposal{Name: uniqueFlowName(flowName(steps), taken), StartPath: startPath(takes[first.take],
		signed[first.take][first.start].at), Params: params, Steps: steps, SeenIn: len(w.seen), sig: w.sig}
}

func valuesDiffer(w *window, signed [][]signedStep, k int) bool {
	var first string
	for i, o := range w.occ {
		v := parseStep(signed[o.take][o.start+k].raw).Value
		if i == 0 {
			first = v
		} else if v != first {
			return true
		}
	}
	return false
}

func withValue(raw json.RawMessage, value string) json.RawMessage {
	var m map[string]any
	if json.Unmarshal(raw, &m) != nil {
		return raw
	}
	m["value"] = value
	out, err := json.Marshal(m)
	if err != nil {
		return raw
	}
	return out
}

func startPath(steps []json.RawMessage, at int) string {
	if parseStep(steps[at]).Kind == "goto" {
		return ""
	}
	for i := at - 1; i >= 0; i-- {
		if st := parseStep(steps[i]); st.Kind == "goto" {
			return PathTemplate(gotoPath(st.URL))
		}
	}
	return ""
}

func slugWords(s, sep string) string {
	var b strings.Builder
	for _, w := range strings.FieldsFunc(strings.ToLower(foldAccents(s)), func(r rune) bool {
		return (r < 'a' || r > 'z') && (r < '0' || r > '9')
	}) {
		if b.Len() > 0 {
			b.WriteString(sep)
		}
		b.WriteString(w)
	}
	return b.String()
}

func flowName(steps []json.RawMessage) string {
	var parts []string
	if st := parseStep(steps[0]); st.Kind == "goto" {
		path := strings.Trim(gotoPath(st.URL), "/")
		if i := strings.LastIndex(path, "/"); i >= 0 {
			path = path[i+1:]
		}
		parts = append(parts, slugWords(path, "-"))
	}
	for i := len(steps) - 1; i >= 0; i-- {
		if st := parseStep(steps[i]); st.Kind == "click" || st.Kind == "press" {
			parts = append(parts, slugWords(targetText(st), "-"))
			break
		}
	}
	name := strings.Trim(strings.Join(nonEmpty(parts), "-"), "-")
	if len(name) > maxFlowNameLen {
		name = strings.TrimRight(name[:maxFlowNameLen], "-")
	}
	if name == "" {
		return "flow"
	}
	return name
}

func targetText(st rawStep) string {
	t := st.Target
	if t == "" {
		t = st.Key
	}
	if i := strings.Index(t, `name="`); i >= 0 {
		rest := t[i+len(`name="`):]
		if j := strings.Index(rest, `"`); j >= 0 {
			return rest[:j]
		}
	}
	return t
}

func nonEmpty(parts []string) []string {
	var out []string
	for _, p := range parts {
		if p != "" {
			out = append(out, p)
		}
	}
	return out
}

func uniqueFlowName(base string, taken map[string]bool) string {
	name := base
	for n := 2; taken[name]; n++ {
		name = base + "-" + strconv.Itoa(n)
	}
	return name
}

func paramName(target string) string {
	name := slugWords(targetText(rawStep{Target: target}), "_")
	if name == "" || (name[0] >= '0' && name[0] <= '9') {
		name = "value_" + name
	}
	if len(name) > 40 {
		name = strings.TrimRight(name[:40], "_")
	}
	return name
}

func uniqueParam(base string, taken []string) string {
	name := base
	for n := 2; slices.Contains(taken, name); n++ {
		name = base + "_" + strconv.Itoa(n)
	}
	return name
}

func (s *Store) InduceFlows(ctx context.Context, ws, projectID, author string) ([]Flow, error) {
	entries, err := s.libraryEntries(ctx, ws, []string{projectID}, true, "")
	if err != nil {
		return nil, err
	}
	if _, err = s.db.ExecContext(ctx, s.rb(`DELETE FROM evidence_flows WHERE workspace_id = ? AND project_id = ?
		AND state = 'proposed' AND source = 'induced'`), ws, projectID); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.save_flow")
	}
	flows, err := s.flowsWhere(ctx, ws, projectID, "")
	if err != nil {
		return nil, err
	}
	known, taken := flowSignatures(flows)
	takes := make([][]json.RawMessage, 0, len(entries))
	for i := range entries {
		if _, steps, decErr := decodeTake(entries[i].take); decErr == nil {
			takes = append(takes, steps)
		}
	}
	out := []Flow{}
	for _, p := range induceFlows(takes, known, taken) {
		steps, mErr := json.Marshal(p.Steps)
		if mErr != nil {
			return nil, apperr.Wrap(mErr, "evidence.errors.save_flow")
		}
		f := Flow{ID: newID(), ProjectID: projectID, Name: p.Name, StartPath: p.StartPath, Params: nonNilStrings(p.Params),
			Steps: steps, Version: 1, State: FlowProposed, Source: FlowInduced, SeenIn: p.SeenIn,
			CreatedBy: author, UpdatedBy: author, CreatedAt: time.Now().UTC()}
		saved, insErr := s.insertFlow(ctx, ws, &f)
		if insErr != nil {
			return nil, insErr
		}
		out = append(out, *saved)
	}
	return out, nil
}

func flowSignatures(flows []Flow) ([][]string, map[string]bool) {
	var sigs [][]string
	names := map[string]bool{}
	for i := range flows {
		names[flows[i].Name] = true
		var steps []json.RawMessage
		if json.Unmarshal(flows[i].Steps, &steps) != nil {
			continue
		}
		signed := signedSteps(steps)
		sig := make([]string, len(signed))
		for k := range signed {
			sig[k] = signed[k].sig
		}
		sigs = append(sigs, sig)
	}
	return sigs, names
}

func nonNilStrings(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}
