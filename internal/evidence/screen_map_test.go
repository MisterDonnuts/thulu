package evidence_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/evidence"
)

func visit(url, fp, kind, target string) evidence.PageVisit {
	v := evidence.PageVisit{URL: url, Fingerprint: fp, Title: "Shop"}
	v.Via.Kind, v.Via.Target = kind, target
	return v
}

func TestTheMapSaysWhereEachScreenWasSeen(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	staging := mustEnv(t, s, "ws", "Staging")
	prod := mustEnv(t, s, "ws", "Prod")
	pw := "hunter2"
	if _, err := s.CreateAccount(ctx, "ws", "ana", evidence.AccountInput{Name: "Admin de staging",
		Fields: map[string]*string{"PASSWORD": &pw}, EnvironmentIDs: envIDs(staging.ID)}); err != nil {
		t.Fatal(err)
	}
	login, err := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "Sign in", TakeSource: evidence.SourceUpload,
		Take: json.RawMessage(`{"version":1,"title":"t","base_url":"https://staging.example.com","steps":[
			{"kind":"goto","url":"/login"},{"kind":"fill","target":"#pw","secret":"ADMIN_DE_STAGING_PASSWORD"},
			{"kind":"click","target":"Sign in"},{"kind":"verify","case":"x","expected":"y","observed":"y"}]}`)})
	if err != nil {
		t.Fatal(err)
	}
	order, err := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "An order", TakeSource: evidence.SourceUpload,
		Take: json.RawMessage(`{"version":1,"title":"t","base_url":"https://staging.example.com","steps":[
			{"kind":"goto","url":"/orders/5"},{"kind":"verify","case":"x","expected":"y","observed":"y"}]}`)})
	if err != nil {
		t.Fatal(err)
	}
	stagingBatch := runCase(t, s, "ws", staging.ID, []string{login.ID}, evidence.RunResult{Status: evidence.RunPass})
	prodBatch := runCase(t, s, "ws", prod.ID, []string{order.ID}, evidence.RunResult{Status: evidence.RunPass})
	record := func(batchID string, pages ...evidence.PageVisit) {
		runs, lerr := s.ListRuns(ctx, evidence.RunFilter{WorkspaceID: "ws", BatchID: batchID})
		if lerr != nil || len(runs) != 1 {
			t.Fatalf("runs %v %v", runs, lerr)
		}
		if rerr := s.RecordScreens(ctx, "ws", runs[0].ID, pages); rerr != nil {
			t.Fatal(rerr)
		}
	}
	record(stagingBatch.ID,
		visit("https://staging.example.com/login", "aaaa", "goto", ""),
		visit("https://staging.example.com/dashboard", "bbbb", "click", "Sign in"),
		visit("https://staging.example.com/orders/77", "cccc", "click", "Orders"))
	record(prodBatch.ID, visit("https://shop.example.com/orders/5", "cccc", "goto", ""))

	inProd := evidence.MapContext{EnvironmentID: prod.ID}
	o, err := s.MapOverview(ctx, "ws", "", inProd)
	if err != nil {
		t.Fatal(err)
	}
	here := map[string]string{}
	for _, sc := range o.Screens {
		here[sc.Path] = sc.Here
	}
	if here["/login"] != evidence.HereNotVerified || here["/orders/:id"] != evidence.HereVerified || len(o.Screens) != 3 {
		t.Fatalf("overview %+v", o.Screens)
	}
	if len(o.Places) != 2 || !strings.Contains(placeAccounts(o.Places), "Admin de staging") {
		t.Fatalf("places %+v", o.Places)
	}

	d, err := s.MapScreen(ctx, "ws", "", "https://anything.example.com/orders/9?tab=1", inProd)
	if err != nil {
		t.Fatal(err)
	}
	if d.Path != "/orders/:id" || len(d.Cases) != 2 || len(d.Sightings) != 2 || len(d.In) != 1 ||
		d.In[0].Path != "/dashboard" || d.In[0].Action != "click Orders" {
		t.Fatalf("screen %+v", d)
	}
	if _, err = s.MapScreen(ctx, "ws", "", "/nowhere", inProd); apperr.KindOf(err) != apperr.KindNotFound {
		t.Fatalf("an unknown screen: %v", err)
	}

	route, err := s.MapRoute(ctx, "ws", "", "/login", "/orders/12")
	if err != nil || len(route) != 2 || route[0].Action != "click Sign in" || route[1].To != "/orders/:id" {
		t.Fatalf("route %+v %v", route, err)
	}
	if none, _ := s.MapRoute(ctx, "ws", "", "/orders/1", "/login"); none != nil {
		t.Fatalf("no recorded way back: %+v", none)
	}

	cov, err := s.MapCoverage(ctx, "ws", "", inProd)
	if err != nil || strings.Join(cov.NotVerifiedHere, ",") != "/dashboard,/login" || cov.Screens != 3 {
		t.Fatalf("coverage %+v %v", cov, err)
	}
}

func placeAccounts(places []evidence.MapPlace) string {
	var out []string
	for _, p := range places {
		out = append(out, p.Accounts...)
	}
	return strings.Join(out, ",")
}
