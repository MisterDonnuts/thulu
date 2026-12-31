package jev

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestScrubReplacesSecretValuesWithTheirNames(t *testing.T) {
	req := Request{
		State:     json.RawMessage(`{"page":{"text":"Welcome qa@example.test"},"elements":["e1: textbox \"Email\" value=\"qa@example.test\"","quote \" hunter2!"]}`),
		Questions: json.RawMessage(`{"bind:X":{"criteria":{"e1":"value=hunter2!"}}}`),
	}
	n, err := Scrub(&req, map[string]string{"QA_EMAIL": "qa@example.test", "QA_PASSWORD": "hunter2!", "PIN": "7"})
	if err != nil {
		t.Fatal(err)
	}
	all := string(req.State) + string(req.Questions)
	if n != 4 || strings.Contains(all, "qa@example") || strings.Contains(all, "hunter2") {
		t.Fatalf("n=%d, left: %s", n, all)
	}
	if !strings.Contains(all, "<secret QA_EMAIL>") || !strings.Contains(all, "<secret QA_PASSWORD>") {
		t.Fatalf("names missing: %s", all)
	}
	if n, _ = Scrub(&req, nil); n != 0 {
		t.Fatalf("nothing to scrub, got %d", n)
	}
}
