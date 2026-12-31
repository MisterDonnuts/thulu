package executor

import (
	"encoding/json"
	"maps"
)

const Tries = 2

type Decision struct {
	Answers map[string]Answer `json:"answers"`
	Model   string            `json:"model"`
	Usage   struct {
		Input  int64 `json:"input_tokens"`
		Output int64 `json:"output_tokens"`
	} `json:"usage"`
}

func NewDecision(model string) *Decision {
	return &Decision{Model: model, Answers: map[string]Answer{}}
}

func (d *Decision) Fill(questions json.RawMessage, ask func() (Reply, error)) error {
	var missing []string
	for range Tries {
		reply, err := ask()
		if err != nil {
			return err
		}
		d.Usage.Input += reply.InputTokens
		d.Usage.Output += reply.OutputTokens
		answers, bad, err := Parse(questions, reply.Text)
		if err != nil {
			return err
		}
		maps.Copy(d.Answers, answers)
		if missing = bad; len(missing) == 0 {
			return nil
		}
	}
	for _, name := range missing {
		if _, answered := d.Answers[name]; !answered {
			d.Answers[name] = Unsure(questions, name)
		}
	}
	return nil
}

func Sign(body []byte, clicks, images string) []byte {
	var out map[string]any
	if err := json.Unmarshal(body, &out); err != nil || out == nil {
		return body
	}
	out["clicks"], out["images"] = clicks, images
	signed, err := json.Marshal(out)
	if err != nil {
		return body
	}
	return signed
}
