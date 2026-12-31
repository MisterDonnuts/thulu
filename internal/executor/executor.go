package executor

import (
	_ "embed"
	"encoding/json"
	"math"
	"sort"
	"strconv"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

//go:embed prompt.md
var system string

func System() string { return strings.TrimSpace(system) }

const (
	typeNoul   = "noul"
	typeChoice = "choice"
)

const (
	plainKey = 0.97
	plainYes = 0.98
	plainNo  = 0.02
)

type question struct {
	Type     string                     `json:"type"`
	Criteria map[string]json.RawMessage `json:"criteria"`
}

type Answer struct {
	Type          string             `json:"type"`
	Noul          *float64           `json:"noul,omitempty"`
	Choice        string             `json:"choice,omitempty"`
	Confidence    float64            `json:"confidence,omitempty"`
	Probabilities map[string]float64 `json:"probabilities,omitempty"`
}

func readQuestions(raw json.RawMessage) (map[string]question, error) {
	var qs map[string]question
	if err := json.Unmarshal(raw, &qs); err != nil || len(qs) == 0 {
		return nil, apperr.Invalid("executor.errors.questions_unreadable")
	}
	for _, q := range qs {
		if q.Type != typeNoul && (q.Type != typeChoice || len(q.Criteria) == 0) {
			return nil, apperr.Invalid("executor.errors.questions_unreadable")
		}
	}
	return qs, nil
}

const templateKeys = 12

func Message(state, questions json.RawMessage) (string, error) {
	qs, err := readQuestions(questions)
	if err != nil {
		return "", err
	}
	if len(state) == 0 {
		state = json.RawMessage(`{}`)
	}
	var b strings.Builder
	b.WriteString(`{"state":`)
	b.Write(state)
	b.WriteString(`,"questions":`)
	b.Write(questions)
	b.WriteString("}\n\nReply with exactly these keys:\n{\n") //i18n:ignore a prompt for the model
	names := sortedKeys(qs)
	for i, name := range names {
		b.WriteString("  " + strconv.Quote(name) + ": " + answerShape(qs[name]))
		if i < len(names)-1 {
			b.WriteString(",")
		}
		b.WriteString("\n")
	}
	b.WriteString("}")
	return b.String(), nil
}

func answerShape(q question) string {
	if q.Type == typeNoul {
		return "0 to 1" //i18n:ignore a prompt for the model
	}
	keys := sortedKeys(q.Criteria)
	if len(keys) > templateKeys {
		return "a key of its criteria (" + keys[0] + ", " + keys[1] + " ... " + keys[len(keys)-1] + ")" //i18n:ignore a prompt for the model
	}
	return strings.Join(keys, " | ")
}

func Parse(questions json.RawMessage, text string) (answers map[string]Answer, bad []string, err error) {
	qs, err := readQuestions(questions)
	if err != nil {
		return nil, nil, err
	}
	from, to := strings.Index(text, "{"), strings.LastIndex(text, "}")
	var raw map[string]json.RawMessage
	if from < 0 || to < from || json.Unmarshal([]byte(text[from:to+1]), &raw) != nil {
		return nil, sortedKeys(qs), nil
	}
	answers = make(map[string]Answer, len(qs))
	for _, name := range sortedKeys(qs) {
		a, ok := readAnswer(qs[name], raw[name])
		if !ok {
			bad = append(bad, name)
			continue
		}
		answers[name] = a
	}
	return answers, bad, nil
}

func Unsure(questions json.RawMessage, name string) Answer {
	var qs map[string]question
	if json.Unmarshal(questions, &qs) != nil || qs[name].Type != typeChoice {
		half := 0.5
		return Answer{Type: typeNoul, Noul: &half}
	}
	p := zeroes(qs[name])
	return Answer{Type: typeChoice, Choice: sortedKeys(qs[name].Criteria)[0], Probabilities: p}
}

func readAnswer(q question, raw json.RawMessage) (Answer, bool) {
	if len(raw) == 0 {
		return Answer{}, false
	}
	if q.Type == typeNoul {
		n, ok := readNoul(raw)
		return Answer{Type: typeNoul, Noul: &n}, ok
	}
	p := zeroes(q)
	var key string
	var spread map[string]json.RawMessage
	switch {
	case json.Unmarshal(raw, &key) == nil:
		if _, ok := p[key]; !ok {
			return Answer{}, false
		}
		p[key] = plainKey
	case json.Unmarshal(raw, &spread) == nil:
		readSpread(p, spread)
	default:
		return Answer{}, false
	}
	top := ""
	for _, k := range sortedKeys(p) {
		if p[k] > 0 && (top == "" || p[k] > p[top]) {
			top = k
		}
	}
	if top == "" {
		return Answer{}, false
	}
	return Answer{Type: typeChoice, Choice: top, Confidence: p[top], Probabilities: p}, true
}

func readSpread(p map[string]float64, spread map[string]json.RawMessage) {
	sum := 0.0
	for k, v := range spread {
		n, ok := readNumber(v)
		if _, known := p[k]; known && ok && n > 0 {
			p[k] = n
			sum += n
		}
	}
	if sum > 1 {
		for k := range p {
			p[k] /= sum
		}
	}
}

func zeroes(q question) map[string]float64 {
	p := make(map[string]float64, len(q.Criteria))
	for k := range q.Criteria {
		p[k] = 0
	}
	return p
}

func readNoul(raw json.RawMessage) (float64, bool) {
	var yes bool
	if json.Unmarshal(raw, &yes) == nil {
		if yes {
			return plainYes, true
		}
		return plainNo, true
	}
	n, ok := readNumber(raw)
	return n, ok && n >= 0 && n <= 1
}

func readNumber(raw json.RawMessage) (float64, bool) {
	var n float64
	if json.Unmarshal(raw, &n) == nil {
		return n, !math.IsNaN(n)
	}
	var s string
	if json.Unmarshal(raw, &s) != nil {
		return 0, false
	}
	n, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
	return n, err == nil && !math.IsNaN(n)
}

func sortedKeys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
