package task

import (
	"strings"
	"unicode/utf8"

	"gopkg.in/yaml.v3"
)

type verdictFacts struct {
	Headline    looseText       `yaml:"headline"`
	NeedsPerson needsPersonList `yaml:"needs_person"`
	Delta       looseList       `yaml:"delta"`
	Next        looseText       `yaml:"next"`
	Ask         looseText       `yaml:"ask"`
}

type NeedsPerson struct {
	Ref string `json:"ref"`
	Ask string `json:"ask"`
	Why string `json:"why"`
}

const NeedsPersonOther = "other"

var NeedsPersonWhys = map[string]bool{
	"real_account": true, "data_write": true, "device": true, "decision": true, "credential": true,
}

func needsPersonWhy(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	if NeedsPersonWhys[s] {
		return s
	}
	return NeedsPersonOther
}

const maxVerdictHeadline = 90

type VerdictMeta struct {
	Verdict     string        `json:"verdict"`
	Reason      string        `json:"reason,omitempty"`
	KickBackTo  string        `json:"kick_back_to,omitempty"`
	Headline    string        `json:"headline,omitempty"`
	NeedsPerson []NeedsPerson `json:"needs_person,omitempty"`
	Delta       any           `json:"delta,omitempty"`
	Next        string        `json:"next,omitempty"`
	Ask         string        `json:"ask,omitempty"`
}

func VerdictMetaOf(body string) *VerdictMeta {
	v := parseVerdict(body)
	if v.Verdict == "" {
		return nil
	}
	return v.meta()
}

func (v stageVerdict) meta() *VerdictMeta {
	m := &VerdictMeta{
		Verdict: v.Verdict, KickBackTo: strings.TrimSpace(v.KickBackTo),
		Headline: v.headline(), NeedsPerson: v.NeedsPerson, Next: string(v.Next),
		Ask: strings.TrimSpace(string(v.Ask)),
	}
	if strings.TrimSpace(v.Reason) != "" {
		m.Reason = v.reasonCode()
	}
	switch {
	case v.Delta.scalar && len(v.Delta.items) == 1:
		m.Delta = v.Delta.items[0]
	case len(v.Delta.items) > 0:
		m.Delta = v.Delta.items
	}
	return m
}

func (v stageVerdict) headline() string {
	h := strings.TrimSpace(string(v.Headline))
	if h == "" {
		h = firstBodyLine(v.Body)
	}
	return cutRunes(h, maxVerdictHeadline)
}

func firstBodyLine(body string) string {
	for line := range strings.SplitSeq(body, "\n") {
		line = strings.TrimSpace(strings.TrimLeft(strings.TrimSpace(line), "#>*- "))
		if line != "" {
			return line
		}
	}
	return ""
}

func cutRunes(s string, limit int) string {
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) <= limit {
		return s
	}
	r := []rune(s)
	return strings.TrimSpace(string(r[:limit-1])) + "…"
}

type looseText string

func (t *looseText) UnmarshalYAML(n *yaml.Node) error {
	*t = looseText(strings.Join(scalars(n), "; "))
	return nil
}

type looseList struct {
	items  []string
	scalar bool
}

func (l *looseList) UnmarshalYAML(n *yaml.Node) error {
	l.items, l.scalar = scalars(n), n.Kind == yaml.ScalarNode
	return nil
}

func scalars(n *yaml.Node) []string {
	switch n.Kind {
	case yaml.ScalarNode:
		if s := strings.TrimSpace(n.Value); s != "" {
			return []string{s}
		}
	case yaml.SequenceNode:
		var out []string
		for _, c := range n.Content {
			switch c.Kind {
			case yaml.ScalarNode:
				out = append(out, scalars(c)...)
			case yaml.MappingNode:
				if s := mappingText(c); s != "" {
					out = append(out, s)
				}
			case yaml.DocumentNode, yaml.SequenceNode, yaml.AliasNode:
			}
		}
		return out
	case yaml.MappingNode:
		if s := mappingText(n); s != "" {
			return []string{s}
		}
	case yaml.DocumentNode, yaml.AliasNode:
	}
	return nil
}

func mappingText(n *yaml.Node) string {
	var parts []string
	for i := 0; i+1 < len(n.Content); i += 2 {
		if v := strings.Join(scalars(n.Content[i+1]), ", "); v != "" {
			parts = append(parts, n.Content[i].Value+": "+v)
		}
	}
	return strings.Join(parts, "; ")
}

type needsPersonList []NeedsPerson

func (l *needsPersonList) UnmarshalYAML(n *yaml.Node) error {
	items := n.Content
	if n.Kind != yaml.SequenceNode {
		items = []*yaml.Node{n}
	}
	var out []NeedsPerson
	for _, c := range items {
		var p NeedsPerson
		switch c.Kind {
		case yaml.ScalarNode:
			p.Ask = strings.TrimSpace(c.Value)
		case yaml.MappingNode:
			for i := 0; i+1 < len(c.Content); i += 2 {
				val := strings.Join(scalars(c.Content[i+1]), "; ")
				switch strings.ToLower(c.Content[i].Value) {
				case "ref", "id", "case":
					p.Ref = val
				case "ask", "what":
					p.Ask = val
				case "why", "reason":
					p.Why = val
				}
			}
		default:
			continue
		}
		if p.Ref == "" && p.Ask == "" {
			continue
		}
		p.Why = needsPersonWhy(p.Why)
		out = append(out, p)
	}
	*l = out
	return nil
}
