package learning

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

//go:embed curator_prompt.md
var curatorSystem string

const (
	digestBudget   = 120_000
	evidenceBudget = 1_500
	knownTextCap   = 6_000
	maxLessons     = 5
	curatorMaxOut  = 4096
	maxRejections  = 10
)

type Asker interface {
	Ask(ctx context.Context, system, user string, maxOut int) (Answer, error)
}

type Answer struct {
	Text         string
	Model        string
	InputTokens  int64
	OutputTokens int64
	CostUSD      float64
}

type Skill struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Text        string `json:"text,omitempty"`
	Agents      int    `json:"agents"`
}

type Library struct {
	Projects []ProjectKnowledge
	Skills   []Skill
	Agents   []string
}

type ProjectKnowledge struct {
	ID    string
	Name  string
	Rules string
	Docs  []Skill
}

type Digest struct {
	Facts      *Facts
	Signals    []Signal
	Library    Library
	Rejections []Rejection
}

func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return strings.ToValidUTF8(s[:n], "") + " […]"
}

func (d *Digest) Render() string {
	var b strings.Builder
	f := d.Facts
	fmt.Fprintf(&b, "# Task %s: %s\nOutcome: %s. Rounds: %d. Projects: %s.\n\n", //i18n:ignore curator prompt
		f.TaskID, f.Title, f.Outcome, f.Rounds, strings.Join(f.ProjectIDs, ", "))
	d.renderSignals(&b)
	d.renderKnowledge(&b)
	d.renderRejections(&b)
	return clip(b.String(), digestBudget)
}

func (d *Digest) renderSignals(b *strings.Builder) {
	b.WriteString("## Signals\n") //i18n:ignore curator prompt
	for i := range d.Signals {
		s := &d.Signals[i]
		fmt.Fprintf(b, "- id=%s type=%s weight=%d agent=%s stage=%s project=%s\n  %s\n", //i18n:ignore curator prompt
			s.ID, s.Type, s.Weight, s.Agent, s.Stage, s.ProjectID, clip(evidenceJSON(&s.Evidence), evidenceBudget))
		if b.Len() > digestBudget/2 {
			fmt.Fprintf(b, "- … %d more signals left out\n", len(d.Signals)-i-1) //i18n:ignore curator prompt
			return
		}
	}
}

func (d *Digest) renderKnowledge(b *strings.Builder) {
	roomFor := func(text string) {
		if text != "" && b.Len() < digestBudget*3/4 {
			fmt.Fprintf(b, "  text:\n%s\n", indent(clip(text, knownTextCap))) //i18n:ignore curator prompt
		}
	}
	b.WriteString("\n## Current knowledge\n") //i18n:ignore curator prompt
	for _, p := range d.Library.Projects {
		fmt.Fprintf(b, "### Project %s (id %s)\nRules:\n%s\n", p.Name, p.ID, orNone(clip(p.Rules, knownTextCap))) //i18n:ignore curator prompt
		for _, doc := range p.Docs {
			fmt.Fprintf(b, "- document %s: %s\n", doc.Name, doc.Description) //i18n:ignore curator prompt
			roomFor(doc.Text)
		}
	}
	b.WriteString("### Workspace skills\n") //i18n:ignore curator prompt
	for _, s := range d.Library.Skills {
		fmt.Fprintf(b, "- %s (used by %d agents): %s\n", s.Name, s.Agents, s.Description) //i18n:ignore curator prompt
		roomFor(s.Text)
	}
	fmt.Fprintf(b, "### Agents of this task\n%s\n", orNone(strings.Join(d.Library.Agents, ", "))) //i18n:ignore curator prompt
}

func (d *Digest) renderRejections(b *strings.Builder) {
	if len(d.Rejections) == 0 {
		return
	}
	b.WriteString("\n## Rejected before (do not propose these again)\n") //i18n:ignore curator prompt
	for i, r := range d.Rejections {
		if i >= maxRejections || b.Len() > digestBudget {
			return
		}
		fmt.Fprintf(b, "- [%s] %s: %s\n  reason: %s\n", r.TargetType, r.Title, clip(r.Text, 400), r.Reason) //i18n:ignore curator prompt
	}
}

func evidenceJSON(e *Evidence) string {
	b, err := json.Marshal(e)
	if err != nil {
		return "(evidence unavailable: " + err.Error() + ")" //i18n:ignore curator prompt
	}
	return string(b)
}

func orNone(s string) string {
	if strings.TrimSpace(s) == "" {
		return "(none)" //i18n:ignore curator prompt
	}
	return s
}

func indent(s string) string { return "    " + strings.ReplaceAll(s, "\n", "\n    ") }

type Lesson struct {
	TargetType  TargetType `json:"target_type"`
	Target      string     `json:"target"`
	Name        string     `json:"name"`
	Operation   string     `json:"operation"`
	Title       string     `json:"title"`
	Description string     `json:"description"`
	OldText     string     `json:"old_text"`
	NewText     string     `json:"new_text"`
	Rationale   string     `json:"rationale"`
	SignalIDs   []string   `json:"signal_ids"`
	Confidence  string     `json:"confidence"`
}

func ParseLessons(text string) ([]Lesson, error) {
	start, end := strings.Index(text, "{"), strings.LastIndex(text, "}")
	if start < 0 || end <= start {
		return nil, apperr.Unprocessable("learning.errors.curator_answer")
	}
	var out struct {
		Lessons []Lesson `json:"lessons"`
	}
	if err := json.Unmarshal([]byte(text[start:end+1]), &out); err != nil {
		return nil, apperr.Wrap(err, "learning.errors.curator_answer")
	}
	if len(out.Lessons) > maxLessons {
		out.Lessons = out.Lessons[:maxLessons]
	}
	return out.Lessons, nil
}

func Curate(ctx context.Context, ask Asker, d *Digest, rejected func(hash string) bool) ([]Proposal, []string, Answer, error) {
	ans, err := ask.Ask(ctx, curatorSystem, d.Render(), curatorMaxOut)
	if err != nil {
		return nil, nil, ans, err
	}
	lessons, err := ParseLessons(ans.Text)
	if err != nil {
		return nil, nil, ans, err
	}
	var (
		out     []Proposal
		dropped []string
	)
	for i := range lessons {
		p, why := Validate(&lessons[i], d, rejected)
		if why != "" {
			dropped = append(dropped, why)
			continue
		}
		out = append(out, p)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Confidence == ConfidenceHigh && out[j].Confidence != ConfidenceHigh })
	return out, dropped, ans, nil
}
