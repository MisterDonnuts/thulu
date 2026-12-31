package evidence_test

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/evidence"
)

func TestCaseTakeKeepsOneCase(t *testing.T) {
	take := json.RawMessage(`{"version":1,"steps":[{"kind":"goto","url":"/"},{"kind":"click","target":"Login"},
		{"kind":"verify","case":"TC-1"},{"kind":"shot"},{"kind":"click","target":"Cart"},{"kind":"verify","case":"TC-2"},
		{"kind":"verify"},{"kind":"click","target":"Pay"},{"kind":"verify","case":"TC-1"},{"kind":"shot"},
		{"kind":"click","target":"Logout"},{"kind":"verify","case":"TC-3"}]}`)
	order := func(raw json.RawMessage) string {
		var got struct {
			Steps []struct{ Kind, Target, Case string } `json:"steps"`
		}
		if err := json.Unmarshal(raw, &got); err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, st := range got.Steps {
			out = append(out, st.Kind+":"+st.Target+st.Case)
		}
		return strings.Join(out, " ")
	}
	for key, want := range map[string]string{
		"TC-1": "goto: click:Login verify:TC-1 shot: click:Cart verify: click:Pay verify:TC-1 shot:",
		"TC-2": "goto: click:Login shot: click:Cart verify:TC-2",
		"tc-3": "goto: click:Login shot: click:Cart verify: click:Pay shot: click:Logout verify:TC-3",
	} {
		if got := order(evidence.CaseTake(take, key)); got != want {
			t.Errorf("%s:\n got %s\nwant %s", key, got, want)
		}
	}
	if got := evidence.CaseTake(take, "TC-9"); !reflect.DeepEqual(got, take) {
		t.Errorf("a take that never checks the case comes back unchanged, got %s", got)
	}
	single := json.RawMessage(`{"version":1,"steps":[{"kind":"goto","url":"/"},{"kind":"verify","case":"TC-1"},{"kind":"click","target":"x"}]}`)
	if got := evidence.CaseTake(single, "TC-1"); !reflect.DeepEqual(got, single) {
		t.Errorf("a one-case take comes back unchanged, got %s", got)
	}
}

func TestSearchAndSimilarLibraryCases(t *testing.T) {
	s, _ := newStores(t)
	ctx := context.Background()
	mustProject(t, s.DB(), "ws", "p1", "tips", "")
	mustProject(t, s.DB(), "ws", "p2", "other", "")
	feat, err := s.CreateFeature(ctx, "ws", "ana", evidence.Feature{ProjectID: "p1", Name: "Checkout"}, true)
	if err != nil {
		t.Fatal(err)
	}
	cartTake := json.RawMessage(`{"version":1,"steps":[{"kind":"goto","url":"https://shop.example.com/cart/items?x=1"},
		{"kind":"click","target":"Pagar"},{"kind":"verify","case":"paid"}]}`)
	for _, c := range []evidence.Case{
		{Title: "Pagar el carrito con tarjeta", Steps: "Abrir el carrito\nPagar con la tarjeta de prueba", ProjectID: "p1",
			FeatureID: feat.ID, Take: cartTake, TakeSource: evidence.SourceUpload},
		{Title: "Agregar propina al total", Steps: "Escribir la propina", Expected: "El total suma la propina", ProjectID: "p1"},
		{Title: "Iniciar sesión", Steps: "Ingresar con la cuenta de prueba y la tarjeta", ProjectID: "p1"},
		{Title: "Pagar el carrito con tarjeta", ProjectID: "p2"},
	} {
		if _, err = s.CreateCase(ctx, "ws", "ana", c); err != nil {
			t.Fatal(err)
		}
	}
	titles := func(hits []evidence.LibraryHit) string {
		var out []string
		for _, h := range hits {
			out = append(out, h.Title)
		}
		return strings.Join(out, ",")
	}
	search := func(q evidence.LibraryQuery) string {
		t.Helper()
		hits, err := s.SearchLibrary(ctx, "ws", []string{"p1"}, q)
		if err != nil {
			t.Fatal(err)
		}
		return titles(hits)
	}
	for name, tc := range map[string]struct {
		q    evidence.LibraryQuery
		want string
	}{
		"title words count double": {evidence.LibraryQuery{Text: "tarjeta"}, "Pagar el carrito con tarjeta,Iniciar sesión"},
		"accents fold":             {evidence.LibraryQuery{Text: "SESION"}, "Iniciar sesión"},
		"expected text counts":     {evidence.LibraryQuery{Text: "total"}, "Agregar propina al total"},
		"feature by name":          {evidence.LibraryQuery{Feature: "checkout"}, "Pagar el carrito con tarjeta"},
		"url under a path":         {evidence.LibraryQuery{URL: "/cart"}, "Pagar el carrito con tarjeta"},
		"url elsewhere":            {evidence.LibraryQuery{URL: "/login"}, ""},
		"no match":                 {evidence.LibraryQuery{Text: "inexistente"}, ""},
	} {
		if got := search(tc.q); got != tc.want {
			t.Errorf("%s: got %q, want %q", name, got, tc.want)
		}
	}
	hits, err := s.SimilarCases(ctx, "ws", []string{"p1"}, "Pagar el carrito con la tarjeta\nAbrir carrito y pagar")
	if err != nil {
		t.Fatal(err)
	}
	if got := titles(hits); got != "Pagar el carrito con tarjeta" || hits[0].Feature != "Checkout" || hits[0].ProjectID != "p1" {
		t.Fatalf("similar = %q %+v", got, hits)
	}
}

func TestCandidateThatExtendsALibraryCaseProposesUpdatingIt(t *testing.T) {
	s, _ := newStores(t)
	ctx := context.Background()
	mustProject(t, s.DB(), "ws", "p1", "tips", "")
	lib, err := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "Login", ProjectID: "p1", Take: mustTake(t),
		TakeSource: evidence.SourceUpload})
	if err != nil {
		t.Fatal(err)
	}
	take := json.RawMessage(`{"version":1,"steps":[{"kind":"goto","url":"/login"},{"kind":"fill","target":"Email","value":"a"},
		{"kind":"click","target":"Enter"},{"kind":"verify","case":"TC-1"}]}`)
	created, err := s.UpsertCandidates(ctx, "ws", "task1", []evidence.CandidateSource{{ProjectID: "p1", TestCaseID: "tc1",
		TestCaseKey: "TC-1", Title: "Login with email", LibraryCaseID: lib.ID, Take: take,
		Runs: []evidence.SourceRun{{Verdict: "pass", RanAt: time.Now(), HasTake: true}}}})
	if err != nil || len(created) != 1 {
		t.Fatalf("candidates: %+v %v", created, err)
	}
	c := created[0]
	if c.Suggestion != evidence.SuggestMerge || c.ReasonCode != evidence.ReasonExtendsLibrary || c.MergeIntoCaseID != lib.ID {
		t.Fatalf("suggestion %q reason %q into %q", c.Suggestion, c.ReasonCode, c.MergeIntoCaseID)
	}
}
