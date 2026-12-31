package executor

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

const twoQuestions = `{"done":{"type":"noul","instructions":"Is it done?"},
	"action":{"type":"choice","instructions":"Pick","criteria":{"click":"a","ask":"b","done":"c"}}}`

func TestMessageEndsWithTheKeysToAnswer(t *testing.T) {
	m, err := Message(json.RawMessage(`{"goal":"buy"}`), json.RawMessage(twoQuestions))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(m, `{"state":{"goal":"buy"},"questions":{`) ||
		!strings.HasSuffix(m, "{\n  \"action\": ask | click | done,\n  \"done\": 0 to 1\n}") {
		t.Fatalf("message:\n%s", m)
	}
	many := map[string]string{}
	for _, c := range "abcdefghijklmnop" {
		many["e"+string(c)] = "x"
	}
	crit, _ := json.Marshal(many)
	m, err = Message(nil, json.RawMessage(`{"q":{"type":"choice","criteria":`+string(crit)+`}}`))
	if err != nil || !strings.Contains(m, "a key of its criteria (ea, eb ... ep)") || !strings.HasPrefix(m, `{"state":{}`) {
		t.Fatalf("long criteria: %v\n%s", err, m)
	}
	for _, bad := range []string{``, `{}`, `[]`, `{"q":{"type":"score"}}`, `{"q":{"type":"choice"}}`} {
		if _, err := Message(nil, json.RawMessage(bad)); err == nil {
			t.Errorf("questions %q were accepted", bad)
		}
	}
}

func TestParseReadsWhatModelsAnswer(t *testing.T) {
	for name, c := range map[string]struct {
		text   string
		done   float64
		action string
		p      float64
		bad    string
	}{
		"plain":            {`{"done": 0.98, "action": "click"}`, 0.98, "click", 0.97, ""},
		"fenced with talk": {"Sure:\n```json\n{\"done\": false, \"action\": \"ask\"}\n```", 0.02, "ask", 0.97, ""},
		"spread":           {`{"done": true, "action": {"click": 0.5, "ask": 0.3}}`, 0.98, "click", 0.5, ""},
		"spread over one":  {`{"done": "0.4", "action": {"click": 3, "ask": "1", "nope": 9}}`, 0.4, "click", 0.75, ""},
		"not an option":    {`{"done": 0.02, "action": "click the button"}`, 0.02, "", 0, "action"},
		"out of range":     {`{"done": 7, "action": "done"}`, 0, "done", 0.97, "done"},
		"missing":          {`{"action": "done"}`, 0, "done", 0.97, "done"},
		"not JSON":         {`I would click it`, 0, "", 0, "action,done"},
		"nothing likely":   {`{"done": 0, "action": {"click": 0}}`, 0, "", 0, "action"},
	} {
		got, bad, err := Parse(json.RawMessage(twoQuestions), c.text)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if strings.Join(bad, ",") != c.bad {
			t.Errorf("%s: bad = %v, want %q", name, bad, c.bad)
		}
		if a, ok := got["action"]; ok != (c.action != "") || a.Choice != c.action || a.Confidence != c.p {
			t.Errorf("%s: action = %+v", name, a)
		}
		if a, ok := got["done"]; ok && *a.Noul != c.done {
			t.Errorf("%s: done = %v", name, *a.Noul)
		}
	}
	if _, _, err := Parse(json.RawMessage(`nope`), `{}`); err == nil {
		t.Error("unreadable questions were accepted")
	}
}

func TestUnsureSettlesNothing(t *testing.T) {
	if a := Unsure(json.RawMessage(twoQuestions), "done"); *a.Noul != 0.5 {
		t.Errorf("noul = %v", *a.Noul)
	}
	if a := Unsure(json.RawMessage(twoQuestions), "action"); a.Confidence != 0 || a.Choice != "ask" || len(a.Probabilities) != 3 {
		t.Errorf("choice = %+v", a)
	}
}

func TestQueueCarriesAQuestionToTheHelperAndBack(t *testing.T) {
	q := NewQueue()
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		j, ok := q.Next(context.Background(), "c1", 5*time.Second)
		if !ok || j.Model != "haiku" {
			t.Errorf("job = %+v, %v", j, ok)
		}
		if q.Answer("c2", Reply{ID: j.ID}) || q.Answer("c1", Reply{ID: "other"}) {
			t.Error("a reply reached a question that was not its own")
		}
		if !q.Answer("c1", Reply{ID: j.ID, Text: "{}"}) {
			t.Error("the reply found nobody waiting")
		}
	}()
	r, err := q.Ask(context.Background(), "c1", Job{ID: "j1", Model: "haiku"}, 5*time.Second)
	if err != nil || r.Text != "{}" {
		t.Fatalf("reply = %+v, %v", r, err)
	}
	wg.Wait()
	if len(q.lanes) != 0 {
		t.Errorf("%d chats left behind", len(q.lanes))
	}
}

func TestQueueSaysWhenNobodyAnswers(t *testing.T) {
	q := NewQueue()
	q.HostGrace = 30 * time.Millisecond
	if _, err := q.Ask(context.Background(), "c1", Job{ID: "j1"}, time.Minute); !errors.Is(err, ErrOffline) {
		t.Fatalf("no helper: %v", err)
	}
	if _, ok := q.Next(context.Background(), "c1", 10*time.Millisecond); ok {
		t.Fatal("a question nobody waits for was handed out")
	}
	go q.Next(context.Background(), "c1", time.Second)
	if _, err := q.Ask(context.Background(), "c1", Job{ID: "j2"}, 60*time.Millisecond); !errors.Is(err, ErrTimeout) {
		t.Fatalf("a helper that never answers: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := q.Ask(ctx, "c9", Job{ID: "j3"}, time.Minute); !errors.Is(err, ErrTimeout) {
		t.Fatalf("a caller that left: %v", err)
	}
}
