package task

import (
	"fmt"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	stagepkg "github.com/MisterDonnuts/thulu/internal/stage"
)

// A stage agent may file its verdict through octopus-api's verdict_submit instead of writing
// verdict.md. The daemon checks it on arrival, so a malformed verdict goes back to the agent while
// its run can still fix it, instead of blocking the task once the run has ended. It is stored as the
// same stage_verdict report a pod's upload of verdict.md is, which readVerdict already reads.

// StageVerdictInput is verdict.md's front matter and body, as JSON.
type StageVerdictInput struct {
	Verdict    string `json:"verdict"`
	KickBackTo string `json:"kick_back_to,omitempty"`
	Return     string `json:"return,omitempty"`
	Scope      string `json:"scope,omitempty"`
	Reason     string `json:"reason,omitempty"`
	Headline   string `json:"headline,omitempty"`
	Next       string `json:"next,omitempty"`
	// A string or a list, as verdict.md takes it.
	Delta       any           `json:"delta,omitempty"`
	NeedsPerson []NeedsPerson `json:"needs_person,omitempty"`
	Ask         string        `json:"ask,omitempty"`
	Body        string        `json:"body"`
}

// VerdictReasons are the reason codes a stage verdict may give, sorted.
func VerdictReasons() []string {
	out := make([]string, 0, len(verdictReasons))
	for r := range verdictReasons {
		out = append(out, r)
	}
	sort.Strings(out)
	return out
}

// Check lists what is wrong with the verdict for a run of stage current on the board stages; nil
// when it can be filed.
func (in *StageVerdictInput) Check(stages stagepkg.Registry, current Stage) []Note {
	in.trim()
	var out []Note
	switch in.Verdict {
	case verdictContinue, verdictKickBack, verdictBlock:
	default:
		out = append(out, NoteOf("task.errors.verdict_input_verdict", "verdict", in.Verdict))
	}
	out = append(out, in.checkRouting(stages, current)...)
	if in.Reason != "" && !verdictReasons[in.Reason] {
		out = append(out, NoteOf("task.errors.verdict_input_reason",
			"reason", in.Reason, "reasons", strings.Join(VerdictReasons(), ", ")))
	}
	if in.Verdict == verdictBlock && in.Ask == "" {
		out = append(out, NoteOf("task.errors.verdict_input_block_ask"))
	}
	if !deltaShape(in.Delta) {
		out = append(out, NoteOf("task.errors.verdict_input_delta"))
	}
	out = append(out, checkNeedsPerson(in.NeedsPerson)...)
	if in.Body == "" {
		out = append(out, NoteOf("task.errors.verdict_input_body"))
	}
	// parseVerdict ends the front matter at the first "---", so a field that holds one cuts it short.
	if front, err := in.frontMatter(); err == nil && strings.Contains(front, "---") {
		out = append(out, NoteOf("task.errors.verdict_input_separator"))
	}
	return out
}

// Where a send-back goes and how it comes back.
func (in *StageVerdictInput) checkRouting(stages stagepkg.Registry, current Stage) []Note {
	var out []Note
	if in.KickBackTo != "" {
		if in.Verdict != verdictKickBack {
			out = append(out, NoteOf("task.errors.verdict_input_kick_back_to_alone"))
		} else if targets := sendBackTargets(stages, current); !containsStage(targets, Stage(in.KickBackTo)) {
			out = append(out, NoteOf("task.errors.verdict_input_kick_back_to",
				"stage", in.KickBackTo, "columns", joinStages(targets)))
		}
	}
	switch {
	case in.Return == "":
	case in.Return != VerdictReturnHere:
		out = append(out, NoteOf("task.errors.verdict_input_return", "value", in.Return))
	case in.Verdict != verdictKickBack:
		out = append(out, NoteOf("task.errors.verdict_input_return_alone"))
	}
	if in.Scope != "" && in.Scope != VerdictScopeGrew {
		out = append(out, NoteOf("task.errors.verdict_input_scope", "value", in.Scope))
	}
	return out
}

func checkNeedsPerson(list []NeedsPerson) []Note {
	var out []Note
	for i, p := range list {
		if strings.TrimSpace(p.Ask) == "" {
			out = append(out, NoteOf("task.errors.verdict_input_needs_person_ask", "n", i+1))
		}
		if why := strings.ToLower(strings.TrimSpace(p.Why)); why != "" && why != NeedsPersonOther && !NeedsPersonWhys[why] {
			out = append(out, NoteOf("task.errors.verdict_input_needs_person_why",
				"n", i+1, "why", p.Why, "whys", strings.Join(needsPersonWhyList(), ", ")))
		}
	}
	return out
}

func (in *StageVerdictInput) trim() {
	for _, f := range []*string{&in.Verdict, &in.KickBackTo, &in.Return, &in.Scope, &in.Reason, &in.Headline,
		&in.Next, &in.Ask} {
		*f = strings.TrimSpace(*f)
	}
	in.Return, in.Scope = strings.ToLower(in.Return), strings.ToLower(in.Scope)
	in.Body = strings.TrimSpace(in.Body)
}

// verdict.md's own field order, so the stored report reads like one an agent wrote.
type verdictDoc struct {
	Verdict     string        `yaml:"verdict"`
	KickBackTo  string        `yaml:"kick_back_to,omitempty"`
	Return      string        `yaml:"return,omitempty"`
	Scope       string        `yaml:"scope,omitempty"`
	Reason      string        `yaml:"reason,omitempty"`
	Headline    string        `yaml:"headline,omitempty"`
	NeedsPerson []NeedsPerson `yaml:"needs_person,omitempty"`
	Delta       any           `yaml:"delta,omitempty"`
	Next        string        `yaml:"next,omitempty"`
	Ask         string        `yaml:"ask,omitempty"`
}

func (in *StageVerdictInput) frontMatter() (string, error) {
	front, err := yaml.Marshal(verdictDoc{
		Verdict: in.Verdict, KickBackTo: in.KickBackTo, Return: in.Return, Scope: in.Scope, Reason: in.Reason,
		Headline: in.Headline, NeedsPerson: in.NeedsPerson, Delta: in.Delta, Next: in.Next, Ask: in.Ask,
	})
	return string(front), err
}

// Markdown is the verdict.md the input stands for. Call it after Check found nothing.
func (in *StageVerdictInput) Markdown() (string, error) {
	front, err := in.frontMatter()
	if err != nil {
		return "", err
	}
	md := fmt.Sprintf("---\n%s---\n\n%s\n", front, in.Body)
	if parseVerdict(md).Verdict != in.Verdict {
		return "", apperr.New("task.errors.verdict_input_round_trip")
	}
	return md, nil
}

// The columns a send-back from current may name, in board order.
func sendBackTargets(stages stagepkg.Registry, current Stage) []Stage {
	from, ok := stages.Get(current)
	if !ok {
		return nil
	}
	var out []Stage
	list := stages.List()
	for i := range list {
		if sendBackTarget(from, list[i]) {
			out = append(out, list[i].ID)
		}
	}
	return out
}

func containsStage(list []Stage, s Stage) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

func joinStages(list []Stage) string {
	parts := make([]string, len(list))
	for i, s := range list {
		parts[i] = string(s)
	}
	return strings.Join(parts, ", ")
}

// A string, or a list of strings and one-level objects: what looseList reads without dropping.
func deltaShape(v any) bool {
	switch x := v.(type) {
	case nil, string:
		return true
	case []any:
		for _, item := range x {
			switch it := item.(type) {
			case string:
			case map[string]any:
				for _, val := range it {
					switch val.(type) {
					case string, float64, bool, nil:
					default:
						return false
					}
				}
			default:
				return false
			}
		}
		return true
	}
	return false
}

func needsPersonWhyList() []string {
	out := make([]string, 0, len(NeedsPersonWhys)+1)
	for w := range NeedsPersonWhys {
		out = append(out, w)
	}
	sort.Strings(out)
	return append(out, NeedsPersonOther)
}
