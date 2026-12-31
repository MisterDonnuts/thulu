package evidence_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/evidence"
)

func signInTake(email, after string) json.RawMessage {
	return json.RawMessage(`{"version":1,"title":"t","base_url":"https://shop.example.com","steps":[
		{"kind":"goto","url":"https://shop.example.com/login?next=1"},
		{"kind":"fill","target":"role=textbox[name=\"Email\"]","value":"` + email + `"},
		{"kind":"fill","target":"role=textbox[name=\"Password\"]","value":"secret"},
		{"kind":"click","target":"role=button[name=\"Sign in\"]"},
		{"kind":"click","target":"` + after + `"},
		{"kind":"verify","case":"done","expected":"ok","observed":"ok"}]}`)
}

func TestInduceFlowsProposesWhatTheLibraryRepeats(t *testing.T) {
	s, _ := newStores(t)
	ctx := context.Background()
	mustProject(t, s.DB(), "ws", "p1", "shop", "")
	for i, tk := range []json.RawMessage{signInTake("ana@example.com", "Cart"), signInTake("bob@example.com", "Orders"),
		signInTake("cy@example.com", "Profile")} {
		if _, err := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "case " + string(rune('a'+i)), ProjectID: "p1",
			Take: tk, TakeSource: evidence.SourceUpload}); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.InduceFlows(ctx, "ws", "p1", "system")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 {
		t.Fatalf("proposals = %+v", got)
	}
	f := got[0]
	if f.Name != "login-sign-in" || f.StartPath != "" || f.SeenIn != 3 || f.State != evidence.FlowProposed ||
		strings.Join(f.Params, ",") != "email" {
		t.Fatalf("proposal %+v", f)
	}
	if !strings.Contains(string(f.Steps), `{{email}}`) || !strings.Contains(string(f.Steps), `"value":"secret"`) {
		t.Fatalf("only the value that differs becomes a parameter: %s", f.Steps)
	}

	again, err := s.InduceFlows(ctx, "ws", "p1", "system")
	if err != nil || len(again) != 1 || again[0].Name != f.Name {
		t.Fatalf("induction is deterministic and replaces its proposals: %+v %v", again, err)
	}
	approved, err := s.DecideFlow(ctx, "ws", again[0].ID, "ana", true)
	if err != nil || approved.State != evidence.FlowActive {
		t.Fatalf("approve: %+v %v", approved, err)
	}
	if _, err = s.DecideFlow(ctx, "ws", approved.ID, "ana", false); apperr.KindOf(err) != apperr.KindConflict {
		t.Fatalf("an active flow is not a proposal: %v", err)
	}
	if more, err := s.InduceFlows(ctx, "ws", "p1", "system"); err != nil || len(more) != 0 {
		t.Fatalf("an active flow is not proposed again: %+v %v", more, err)
	}
}

func TestInducedFlowAfterAPageNeedsThatPage(t *testing.T) {
	s, _ := newStores(t)
	ctx := context.Background()
	mustProject(t, s.DB(), "ws", "p1", "shop", "")
	take := func(qty string) json.RawMessage {
		return json.RawMessage(`{"version":1,"title":"t","base_url":"https://shop.example.com","steps":[
		{"kind":"goto","url":"/products/4` + qty + `"},
		{"kind":"fill","target":"role=spinbutton[name=\"Quantity\"]","value":"` + qty + `"},
		{"kind":"click","target":"role=button[name=\"Add to cart\"]"},
		{"kind":"verify","case":"x","expected":"y","observed":"y"}]}`)
	}
	for i, qty := range []string{"1", "3"} {
		if _, err := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "add " + qty + string(rune('a'+i)), ProjectID: "p1",
			Take: take(qty), TakeSource: evidence.SourceUpload}); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.InduceFlows(ctx, "ws", "p1", "system")
	if err != nil || len(got) != 1 {
		t.Fatalf("%+v %v", got, err)
	}
	if got[0].StartPath != "/products/:id" || got[0].Name != "add-to-cart" || len(got[0].Params) != 1 {
		t.Fatalf("a flow that starts after a page needs that page: %+v", got[0])
	}
}

func TestFlowsAreVersionedAndReachTheRunner(t *testing.T) {
	s, _ := newStores(t)
	ctx := context.Background()
	mustProject(t, s.DB(), "ws", "p1", "shop", "")
	steps := json.RawMessage(`[{"kind":"goto","url":"/login"},{"kind":"fill","target":"Email","value":"{{email}}"}]`)
	params := []string{"email"}
	f, err := s.CreateFlow(ctx, "ws", "p1", "ana", evidence.FlowInput{Name: "login", Params: &params, Steps: steps})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.CreateFlow(ctx, "ws", "p1", "ana", evidence.FlowInput{Name: "login", Steps: steps}); apperr.KindOf(err) != apperr.KindConflict {
		t.Fatalf("a taken name: %v", err)
	}
	for _, bad := range []evidence.FlowInput{{Name: "Bad Name", Steps: steps}, {Name: "x", Steps: json.RawMessage(`[]`)},
		{Name: "x", Steps: json.RawMessage(`[{"kind":"use","flow":"x"}]`)}} {
		if _, err = s.CreateFlow(ctx, "ws", "p1", "ana", bad); apperr.KindOf(err) != apperr.KindInvalid {
			t.Errorf("%+v: %v", bad, err)
		}
	}
	start := "/login"
	if f, err = s.UpdateFlow(ctx, "ws", f.ID, "bob", evidence.FlowInput{StartPath: &start}); err != nil || f.Version != 2 {
		t.Fatalf("update: %+v %v", f, err)
	}
	versions, err := s.FlowVersions(ctx, "ws", f.ID)
	if err != nil || len(versions) != 2 || versions[0].StartPath != "/login" || versions[1].StartPath != "" {
		t.Fatalf("versions: %+v %v", versions, err)
	}
	take := json.RawMessage(`{"version":1,"title":"t","base_url":"https://shop.example.com","steps":[
		{"kind":"use","flow":"login","params":{"email":"a@example.com"}},{"kind":"verify","case":"x","expected":"y","observed":"y"}]}`)
	if _, err = s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "uses it", ProjectID: "p1", Take: take,
		TakeSource: evidence.SourceUpload}); err != nil {
		t.Fatal(err)
	}
	if f, err = s.GetFlow(ctx, "ws", f.ID); err != nil || len(f.UsedBy) != 1 {
		t.Fatalf("used by: %+v %v", f, err)
	}
	lib, err := s.RunnerLibrary(ctx, "ws", "p1")
	if err != nil {
		t.Fatal(err)
	}
	var got struct {
		Flows map[string]struct {
			Params []string        `json:"params"`
			Start  string          `json:"start"`
			Steps  json.RawMessage `json:"steps"`
		} `json:"flows"`
	}
	if err = json.Unmarshal(lib, &got); err != nil || got.Flows["login"].Start != "/login" || len(got.Flows["login"].Params) != 1 {
		t.Fatalf("runner library %s %v", lib, err)
	}
	if _, err = s.GetFlow(ctx, "other", f.ID); apperr.KindOf(err) != apperr.KindNotFound {
		t.Fatalf("another workspace's flow: %v", err)
	}
}

func TestAFlowThatDoesNotApplyIsNotAFailure(t *testing.T) {
	r := evidence.Run{Status: evidence.RunFail, Failures: []evidence.Failure{{Step: 3, Kind: evidence.FailurePrecondition}}}
	if o, c := evidence.RunOutcome(&r, nil); o != evidence.OutcomeNotRun || c != evidence.CauseNotApplicable {
		t.Fatalf("%s %s", o, c)
	}
	r.Status = evidence.RunPass
	if o, _ := evidence.RunOutcome(&r, nil); o != evidence.OutcomePass {
		t.Fatalf("a pass stays a pass: %s", o)
	}
}
