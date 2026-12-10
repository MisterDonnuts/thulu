package evidence

import (
	"encoding/json"
	"sort"
	"strings"
)

// One step of the case page: an action with the checks and shots that follow it. Index is the
// position in this list; checks, failures and findings that name a take step land on the action that
// owns it.
type StepView struct {
	Index           int         `json:"index"`
	Kind            string      `json:"kind"`
	Label           string      `json:"label"`
	StartMS         *int64      `json:"start_ms"`
	EndMS           *int64      `json:"end_ms"`
	WaitCutMS       int64       `json:"wait_cut_ms"`
	ShotArtifactIDs []string    `json:"shot_artifact_ids"`
	Ran             bool        `json:"ran"`
	Error           string      `json:"error"`
	Checks          []StepCheck `json:"checks"`
	takeSteps       []int
}

type StepCheck struct {
	Label    string   `json:"label"`
	Expected string   `json:"expected"`
	Observed string   `json:"observed"`
	Pass     *bool    `json:"pass"`
	Measured bool     `json:"measured"`
	Metric   string   `json:"metric"`
	Value    *float64 `json:"value"`
	takeStep int
}

type FindingGroup struct {
	Kind   string `json:"kind"`
	Text   string `json:"text"`
	URL    string `json:"url"`
	Status int    `json:"status"`
	Count  int    `json:"count"`
	Steps  []int  `json:"steps"`
}

type rawStep struct {
	Kind     string `json:"kind"`
	Label    string `json:"label"`
	URL      string `json:"url"`
	Target   string `json:"target"`
	Key      string `json:"key"`
	Case     string `json:"case"`
	Expected string `json:"expected"`
	Secret   string `json:"secret"`
	URLPart  string `json:"url_part"`
	Flow     string `json:"flow"`
}

var droppedKinds = map[string]bool{"note": true, "beat": true, "hold": true, "viewport": true}

// Checks and shots fold into the action before them.
var foldedKinds = map[string]bool{"verify": true, "a11y": true, "shot": true}

func stepLabel(st rawStep) string {
	if st.Label != "" {
		return st.Label
	}
	for _, v := range []string{st.URL, st.Target, st.Key, st.URLPart, st.Flow} {
		if v != "" {
			return st.Kind + " " + v
		}
	}
	return st.Kind
}

func parseRawSteps(take json.RawMessage) []rawStep {
	var t struct {
		Steps []rawStep `json:"steps"`
	}
	if len(take) == 0 || json.Unmarshal(take, &t) != nil {
		return nil
	}
	return t.Steps
}

// BuildStepView lays the take out as the case page shows it; run nil gives the take alone (nothing
// ran, no verdicts).
func BuildStepView(take json.RawMessage, run *Run) []StepView {
	l := layoutSteps(parseRawSteps(take))
	if run == nil {
		return l.views
	}
	views := l.views
	fillChecks(views, l.owner, l.verifyOrder, run.Checks)
	for n, id := range run.ShotIDs {
		if n < len(l.shotOrder) {
			v := &views[l.owner[l.shotOrder[n]]]
			v.ShotArtifactIDs = append(v.ShotArtifactIDs, id)
		}
	}
	fillTimeline(views, l.owner, run.Timeline)
	markRan(views, l.owner, run.Failures)
	return views
}

// stepLayout is the take folded into views: owner maps a take step to its view, verifyOrder and
// shotOrder list the take steps that are checks and shots, in order.
type stepLayout struct {
	views       []StepView
	owner       map[int]int
	verifyOrder []int
	shotOrder   []int
}

func layoutSteps(steps []rawStep) stepLayout {
	l := stepLayout{views: []StepView{}, owner: map[int]int{}}
	for i := range steps {
		st := &steps[i]
		if droppedKinds[st.Kind] {
			continue
		}
		if !foldedKinds[st.Kind] || len(l.views) == 0 {
			l.views = append(l.views, StepView{Index: len(l.views), Kind: st.Kind, Label: stepLabel(*st),
				ShotArtifactIDs: []string{}, Checks: []StepCheck{}})
		}
		l.owner[i] = len(l.views) - 1
		v := &l.views[l.owner[i]]
		v.takeSteps = append(v.takeSteps, i)
		switch st.Kind {
		case "verify", "a11y":
			l.verifyOrder = append(l.verifyOrder, i)
			label := st.Label
			if label == "" {
				label = st.Case
			}
			v.Checks = append(v.Checks, StepCheck{Label: label, Expected: st.Expected, takeStep: i})
		case "shot":
			l.shotOrder = append(l.shotOrder, i)
		}
	}
	return l
}

// markRan puts each failure's error on its view and marks as ran every view up to the furthest one the
// run left a trace on: a failure, a check verdict or a timeline entry (all of them when no failure names a step).
// The replay goes on past a failed step, so a failure alone does not say where it stopped; only a
// guard stop ends it early, and then the views past the last trace never ran. Call it after fillChecks
// and fillTimeline.
func markRan(views []StepView, owner map[int]int, failures []Failure) {
	reached := -1
	for _, f := range failures {
		vi, ok := owner[f.Step]
		if !ok {
			continue
		}
		if views[vi].Error == "" {
			views[vi].Error = f.Error
		}
		reached = max(reached, vi)
	}
	if reached < 0 {
		for i := range views {
			views[i].Ran = true
		}
		return
	}
	for i := range views {
		if views[i].StartMS != nil {
			reached = max(reached, i)
		}
		for j := range views[i].Checks {
			c := &views[i].Checks[j]
			// A check the run reported on a step the take does not own lands on the last view; it does
			// not say that view was reached.
			if vi, ok := owner[c.takeStep]; ok && vi == i && c.Pass != nil {
				reached = max(reached, i)
			}
		}
	}
	for i := range views {
		views[i].Ran = i <= reached
	}
}

// fillChecks joins the run's checks to the take's verify steps by Check.Step, or by order for runs
// from before that field.
func fillChecks(views []StepView, owner map[int]int, verifyOrder []int, checks []Check) {
	byStep := checksByStep(checks, verifyOrder)
	for i := range views {
		for j := range views[i].Checks {
			sc := &views[i].Checks[j]
			c, ok := byStep[sc.takeStep]
			if !ok {
				continue
			}
			applyCheck(sc, &c)
			delete(byStep, sc.takeStep)
		}
	}
	// A check whose step the take does not have (an older take) lands on the step it names, or the last.
	if len(views) == 0 {
		return
	}
	rest := make([]int, 0, len(byStep))
	for step := range byStep {
		rest = append(rest, step)
	}
	sort.Ints(rest)
	for _, step := range rest {
		vi, ok := owner[step]
		if !ok {
			vi = len(views) - 1
		}
		c := byStep[step]
		pass := c.Pass
		views[vi].Checks = append(views[vi].Checks, StepCheck{Label: c.Label, Expected: c.Expected,
			Observed: c.Observed, Pass: &pass, Measured: c.Measured, Metric: c.Metric, Value: c.Value, takeStep: step})
	}
}

// checksByStep keys the run's checks by take step; the first check for a step wins.
func checksByStep(checks []Check, verifyOrder []int) map[int]Check {
	byStep := map[int]Check{}
	for n := range checks {
		c := &checks[n]
		step := -1
		switch {
		case c.Step != nil:
			step = *c.Step
		case n < len(verifyOrder):
			step = verifyOrder[n]
		}
		if _, dup := byStep[step]; step >= 0 && !dup {
			byStep[step] = *c
		}
	}
	return byStep
}

// applyCheck copies what the run saw onto the take's check; the run's label and expectation win when set.
func applyCheck(sc *StepCheck, c *Check) {
	pass := c.Pass
	sc.Pass, sc.Observed, sc.Measured, sc.Metric, sc.Value = &pass, c.Observed, c.Measured, c.Metric, c.Value
	if c.Label != "" {
		sc.Label = c.Label
	}
	if c.Expected != "" {
		sc.Expected = c.Expected
	}
}

func fillTimeline(views []StepView, owner map[int]int, timeline []TimelineEntry) {
	for _, t := range timeline {
		vi, ok := owner[t.Step]
		if !ok {
			continue
		}
		v := &views[vi]
		start, end := t.StartMS, t.EndMS
		if v.StartMS == nil || start < *v.StartMS {
			v.StartMS = &start
		}
		if v.EndMS == nil || end > *v.EndMS {
			v.EndMS = &end
		}
		v.WaitCutMS += t.WaitMS
	}
}

// GroupFindings sums repeated findings and lists the steps (StepView indexes) they were filed under.
func GroupFindings(take json.RawMessage, findings []Finding) []FindingGroup {
	owner := map[int]int{}
	pos := -1
	steps := parseRawSteps(take)
	for i := range steps {
		if droppedKinds[steps[i].Kind] {
			continue
		}
		if !foldedKinds[steps[i].Kind] || pos < 0 {
			pos++
		}
		owner[i] = pos
	}
	type key struct {
		kind, text, url string
		status          int
	}
	index := map[key]int{}
	out := []FindingGroup{}
	for _, f := range findings {
		k := key{f.Kind, strings.TrimSpace(f.Text), f.URL, f.Status}
		i, ok := index[k]
		if !ok {
			i = len(out)
			index[k] = i
			out = append(out, FindingGroup{Kind: f.Kind, Text: k.text, URL: f.URL, Status: f.Status, Steps: []int{}})
		}
		n := f.Count
		if n < 1 {
			n = 1
		}
		out[i].Count += n
		step, ok := owner[f.Step]
		if !ok {
			step = f.Step
		}
		if !containsInt(out[i].Steps, step) {
			out[i].Steps = append(out[i].Steps, step)
		}
	}
	for i := range out {
		sort.Ints(out[i].Steps)
	}
	return out
}

func containsInt(list []int, v int) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}
