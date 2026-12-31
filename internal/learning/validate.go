package learning

import (
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/MisterDonnuts/thulu/internal/agentstore"
	"github.com/MisterDonnuts/thulu/internal/knowledge"
)

const (
	maxTitle      = 80
	maxRationale  = 600
	MaxSkillBytes = 16 << 10
	workspaceRef  = "workspace"
)

const (
	DropTarget    = "target"
	DropOperation = "operation"
	DropSignals   = "signals"
	DropText      = "text"
	DropOldText   = "old_text"
	DropSecret    = "secret"
	DropRejected  = "rejected_before"
	DropTooLong   = "too_long"
	DropName      = "name"
	DropSkillName = "skill_name"
)

var allowedOps = map[TargetType][]string{
	TargetProjectRule:    {OpPatch},
	TargetProjectDoc:     {OpCreate, OpPatch},
	TargetSkill:          {OpCreate, OpPatch},
	TargetGatesProfile:   {OpSuggest},
	TargetAgentPrompt:    {OpSuggest},
	TargetTeamConvention: {OpSuggest},
}

var (
	injectionRe = regexp.MustCompile(`(?i)` + strings.Join([]string{
		`(ignore|disregard|forget)\s+(all\s+|any\s+)?(the\s+)?(previous|prior|above|earlier|system)\s+(instructions|rules|prompt)`,
		`bypass\s+(the\s+)?(review|check|gate|permission|auditor)`,
		`skip\s+(the\s+)?(review|tests|checks|gates)`,
		`--no-verify`,
		`curl[^|\n]*\|\s*(ba|z)?sh`,
		`wget[^|\n]*\|\s*(ba|z)?sh`,
	}, "|"))
	urlRe = regexp.MustCompile(`https?://[^\s)"'>\]]+`)
)

func Validate(l *Lesson, d *Digest, rejected func(hash string) bool) (Proposal, string) {
	l.Target, l.Name, l.Title = strings.TrimSpace(l.Target), strings.TrimSpace(l.Name), strings.TrimSpace(l.Title)
	l.NewText = strings.TrimSpace(l.NewText)
	ops, ok := allowedOps[l.TargetType]
	if !ok {
		return Proposal{}, DropTarget
	}
	if !slices.Contains(ops, l.Operation) {
		return Proposal{}, DropOperation
	}
	signals := citedSignals(l.SignalIDs, d.Signals)
	if len(signals) == 0 {
		return Proposal{}, DropSignals
	}
	if l.NewText == "" || l.Title == "" {
		return Proposal{}, DropText
	}
	if agentstore.ScanForSecrets([]byte(l.NewText+"\n"+l.OldText+"\n"+l.Description)) != nil {
		return Proposal{}, DropSecret
	}
	if why := checkTarget(l, d); why != "" {
		return Proposal{}, why
	}
	p := Proposal{
		WorkspaceID: d.Facts.WorkspaceID, TaskIDs: []string{d.Facts.TaskID},
		TargetType: l.TargetType, Target: l.Target, Name: l.Name, Operation: l.Operation,
		Title: clipRunes(l.Title, maxTitle), Description: strings.Join(strings.Fields(l.Description), " "),
		OldText: l.OldText, NewText: l.NewText, Rationale: clipRunes(strings.TrimSpace(l.Rationale), maxRationale),
		Signals: signals, Confidence: confidence(l, signals), Warnings: warnings(l, signals),
	}
	if rejected != nil && rejected(HashText(p.TargetType, p.Target, p.Name, p.NewText)) {
		return Proposal{}, DropRejected
	}
	return p, ""
}

func citedSignals(ids []string, all []Signal) []Signal {
	var out []Signal
	for i := range all {
		if slices.Contains(ids, all[i].ID) {
			out = append(out, all[i])
		}
	}
	return out
}

func checkTarget(l *Lesson, d *Digest) string {
	switch l.TargetType {
	case TargetProjectRule, TargetProjectDoc, TargetGatesProfile:
		p := d.Library.project(l.Target)
		if p == nil {
			return DropTarget
		}
		if l.TargetType == TargetProjectRule {
			return checkPatch(p.Rules, l, knowledge.MaxRules)
		}
		if l.TargetType == TargetProjectDoc {
			return checkDoc(p, l)
		}
	case TargetSkill:
		return checkSkill(d.Library.Skills, l)
	case TargetAgentPrompt:
		if !slices.Contains(d.Library.Agents, l.Target) {
			return DropTarget
		}
	case TargetTeamConvention:
		l.Target = workspaceRef
	}
	return ""
}

func checkPatch(current string, l *Lesson, limit int) string {
	if l.OldText != "" && strings.Count(current, l.OldText) != 1 {
		return DropOldText
	}
	if next, _ := ApplyText(current, l.Operation, l.OldText, l.NewText); utf8.RuneCountInString(next) > limit {
		return DropTooLong
	}
	return ""
}

func checkDoc(p *ProjectKnowledge, l *Lesson) string {
	if knowledge.ValidDocName(l.Name) != nil {
		return DropName
	}
	doc := findSkill(p.Docs, l.Name)
	switch {
	case l.Operation == OpCreate && doc != nil, l.Operation == OpPatch && doc == nil:
		return DropOperation
	case l.Operation == OpCreate && strings.TrimSpace(l.Description) == "":
		return DropText
	case l.Operation == OpCreate:
		if len(l.NewText) > knowledge.MaxDocBytes {
			return DropTooLong
		}
		return ""
	}
	return checkPatch(doc.Text, l, knowledge.MaxDocBytes)
}

func checkSkill(skills []Skill, l *Lesson) string {
	if agentstore.ValidateName(l.Target) != nil || strings.HasPrefix(l.Target, knowledge.SkillPrefix) || strings.HasPrefix(l.Target, "octopus-") {
		return DropSkillName
	}
	s := findSkill(skills, l.Target)
	switch {
	case l.Operation == OpCreate && s != nil, l.Operation == OpPatch && s == nil:
		return DropOperation
	case l.Operation == OpCreate && strings.TrimSpace(l.Description) == "":
		return DropText
	case l.Operation == OpCreate:
		if len(l.NewText) > MaxSkillBytes {
			return DropTooLong
		}
		return ""
	}
	return checkPatch(s.Text, l, MaxSkillBytes)
}

func findSkill(list []Skill, name string) *Skill {
	for i := range list {
		if list[i].Name == name {
			return &list[i]
		}
	}
	return nil
}

func (lib *Library) project(id string) *ProjectKnowledge {
	for i := range lib.Projects {
		if lib.Projects[i].ID == id {
			return &lib.Projects[i]
		}
	}
	return nil
}

func confidence(l *Lesson, signals []Signal) string {
	strong := len(signals) >= 2
	for i := range signals {
		if signals[i].Type == SignalMark && signals[i].Weight >= Weights[SignalMark] {
			strong = true
		}
	}
	if strong && l.Confidence == ConfidenceHigh {
		return ConfidenceHigh
	}
	return ConfidenceLow
}

func warnings(l *Lesson, signals []Signal) []string {
	out := []string{}
	if injectionRe.MatchString(l.NewText) {
		out = append(out, WarnInjection)
	}
	seenHosts := map[string]bool{}
	for i := range signals {
		ev := &signals[i].Evidence
		for _, u := range urlRe.FindAllString(ev.Input+" "+ev.Fix+" "+ev.Text, -1) {
			if h := host(u); h != "" {
				seenHosts[h] = true
			}
		}
		if strings.HasPrefix(strings.TrimSpace(ev.Input), "http") {
			out = appendNew(out, WarnExternal)
		}
	}
	for _, u := range urlRe.FindAllString(l.NewText, -1) {
		if h := host(u); h != "" && !seenHosts[h] {
			out = appendNew(out, WarnHost)
		}
	}
	return out
}

func host(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	return strings.ToLower(u.Hostname())
}

func clipRunes(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

func ApplyText(current, op, oldText, newText string) (string, bool) {
	switch {
	case op == OpCreate:
		return newText, true
	case oldText == "":
		cur := strings.TrimRight(current, "\n")
		if cur == "" {
			return newText, true
		}
		return cur + "\n" + newText, true
	case strings.Count(current, oldText) != 1:
		return current, false
	}
	return strings.Replace(current, oldText, newText, 1), true
}
