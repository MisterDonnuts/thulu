package task

import (
	"strings"
	"testing"

	stagepkg "github.com/MisterDonnuts/thulu/internal/stage"
	"github.com/MisterDonnuts/thulu/internal/stage/stagetest"
)

func problemKeys(notes []Note) []string {
	var out []string
	for _, n := range notes {
		out = append(out, n.Key)
	}
	return out
}

func TestStageVerdictInput_CheckNamesEachProblem(t *testing.T) {
	t.Parallel()
	stages := stagepkg.NewSnapshot(stagetest.Flow())
	cases := []struct {
		name string
		in   StageVerdictInput
		want []string
	}{
		{"fine", StageVerdictInput{Verdict: "continue", Body: "ok"}, nil},
		{"fine send-back with a lane", StageVerdictInput{Verdict: "kick_back", KickBackTo: "refinement", Return: "Here",
			Reason: "gates_failed", Delta: []any{"F1", map[string]any{"id": "AC-2", "status": "new"}}, Body: "F1"}, nil},
		{"fine block", StageVerdictInput{Verdict: "block", Ask: "Which currency?", Body: "stuck",
			NeedsPerson: []NeedsPerson{{Ask: "log in", Why: "real_account"}}}, nil},
		{"unknown verdict, no body", StageVerdictInput{Verdict: "pass"},
			[]string{"task.errors.verdict_input_verdict", "task.errors.verdict_input_body"}},
		{"kick_back_to on continue", StageVerdictInput{Verdict: "continue", KickBackTo: "refinement", Body: "x"},
			[]string{"task.errors.verdict_input_kick_back_to_alone"}},
		{"kick_back_to ahead", StageVerdictInput{Verdict: "kick_back", KickBackTo: "testing", Body: "x"},
			[]string{"task.errors.verdict_input_kick_back_to"}},
		{"kick_back_to itself", StageVerdictInput{Verdict: "kick_back", KickBackTo: "in_progress", Body: "x"},
			[]string{"task.errors.verdict_input_kick_back_to"}},
		{"return elsewhere, scope shrank", StageVerdictInput{Verdict: "kick_back", Return: "there", Scope: "shrank", Body: "x"},
			[]string{"task.errors.verdict_input_return", "task.errors.verdict_input_scope"}},
		{"return on block", StageVerdictInput{Verdict: "block", Return: "here", Ask: "a", Body: "x"},
			[]string{"task.errors.verdict_input_return_alone"}},
		{"unknown reason", StageVerdictInput{Verdict: "kick_back", Reason: "vibes", Body: "x"},
			[]string{"task.errors.verdict_input_reason"}},
		{"block without ask", StageVerdictInput{Verdict: "block", Body: "x"},
			[]string{"task.errors.verdict_input_block_ask"}},
		{"delta of numbers", StageVerdictInput{Verdict: "continue", Delta: []any{1.0}, Body: "x"},
			[]string{"task.errors.verdict_input_delta"}},
		{"a separator in a field", StageVerdictInput{Verdict: "continue", Headline: "before --- after", Body: "x"},
			[]string{"task.errors.verdict_input_separator"}},
		{"needs_person without ask, odd why", StageVerdictInput{Verdict: "continue", Body: "x",
			NeedsPerson: []NeedsPerson{{Why: "mood"}}},
			[]string{"task.errors.verdict_input_needs_person_ask", "task.errors.verdict_input_needs_person_why"}},
	}
	for _, c := range cases {
		in := c.in
		got := problemKeys(in.Check(stages, "in_progress"))
		if strings.Join(got, ",") != strings.Join(c.want, ",") {
			t.Errorf("%s: problems %v, want %v", c.name, got, c.want)
		}
	}
}

// What verdict_submit stores reads back as the verdict.md an agent would have written.
func TestStageVerdictInput_MarkdownReadsBack(t *testing.T) {
	t.Parallel()
	in := StageVerdictInput{Verdict: " kick_back ", KickBackTo: "refinement", Return: "here", Scope: "grew",
		Reason: "review_blocking", Headline: "F1: race in debit()", Next: "fix it\nand test it",
		Delta:       []any{"F1 new", map[string]any{"id": "AC-3", "status": "fixed"}},
		NeedsPerson: []NeedsPerson{{Ref: "TC-2", Ask: "run it on a phone", Why: "device"}},
		Body:        "---\nF1 race at debit.go:42\n"}
	if p := in.Check(stagepkg.NewSnapshot(stagetest.Flow()), "in_progress"); len(p) > 0 {
		t.Fatalf("problems: %v", problemKeys(p))
	}
	md, err := in.Markdown()
	if err != nil {
		t.Fatal(err)
	}
	v := parseVerdict(md)
	if v.Verdict != "kick_back" || v.KickBackTo != "refinement" || v.Return != "here" || v.Scope != "grew" ||
		v.Reason != "review_blocking" || string(v.Headline) != "F1: race in debit()" || string(v.Next) != "fix it\nand test it" {
		t.Errorf("read back as %+v:\n%s", v, md)
	}
	if len(v.Delta.items) != 2 || v.Delta.items[1] != "id: AC-3; status: fixed" {
		t.Errorf("delta read back as %v", v.Delta.items)
	}
	if len(v.NeedsPerson) != 1 || v.NeedsPerson[0] != (NeedsPerson{Ref: "TC-2", Ask: "run it on a phone", Why: "device"}) {
		t.Errorf("needs_person read back as %+v", v.NeedsPerson)
	}
	if v.Body != "---\nF1 race at debit.go:42" {
		t.Errorf("body read back as %q", v.Body)
	}
}
