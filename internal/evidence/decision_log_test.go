package evidence

import (
	"encoding/json"
	"testing"
)

func TestDecisionEntryKeepsTheLikeliestOptionsWithTheirText(t *testing.T) {
	state := `{"goal":"buy","page":{"url":"https://shop.test/cart","title":"Cart","text":"long page text"},
		"history":["step 1: a","step 2: b","step 3: c","step 4: d"],"parts":[{"n":1,"status":"done"}]}`
	questions := `{"action":{"type":"choice","criteria":{"click":"click something","back":"go back","fill":"fill","scroll":"scroll"}},
		"progress":{"type":"score","criteria":["not started","achieved"]}}`
	answer := `{"answers":{"action":{"choice":"click","probabilities":{"click":0.7,"back":0.2,"fill":0.06,"scroll":0.04}},
		"done":{"noul":0.123},"progress":{"score":"achieved"}}}`
	var got struct {
		URL       string   `json:"url"`
		History   []string `json:"history"`
		Parts     []any    `json:"parts"`
		Text      string   `json:"text"`
		Decisions map[string]struct {
			Noul  *float64 `json:"noul"`
			Score *string  `json:"score"`
			Top   []struct {
				Option, Text string
				P            float64
			} `json:"top"`
		} `json:"decisions"`
	}
	if err := json.Unmarshal(DecisionEntry([]byte(state), []byte(questions), []byte(answer)), &got); err != nil {
		t.Fatal(err)
	}
	if got.URL != "https://shop.test/cart" || len(got.History) != 3 || got.History[0] != "step 2: b" || len(got.Parts) != 1 || got.Text != "" {
		t.Fatalf("entry: %+v", got)
	}
	a := got.Decisions["action"]
	if len(a.Top) != 3 || a.Top[0].Option != "click" || a.Top[0].Text != "click something" || a.Top[1].Option != "back" {
		t.Fatalf("action: %+v", a)
	}
	if d := got.Decisions["done"]; d.Noul == nil || *d.Noul != 0.123 {
		t.Fatalf("done: %+v", d)
	}
	if p := got.Decisions["progress"]; p.Score == nil || *p.Score != "achieved" {
		t.Fatalf("progress: %+v", p)
	}
}
