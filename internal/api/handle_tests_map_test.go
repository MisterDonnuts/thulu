package api

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/evidence"
)

func TestMapRoutesAnswerForAProjectAndForATask(t *testing.T) {
	srv, h, store, token, ws, taskID := newLibraryTask(t)
	tk, err := srv.taskStore.GetRow(t.Context(), taskID)
	if err != nil {
		t.Fatal(err)
	}
	pid := tk.ProjectIDs[0]
	env, err := store.CreateEnvironment(t.Context(), ws, "ana", evidence.Environment{Name: "Staging", BaseURL: "https://staging.example.com"})
	if err != nil {
		t.Fatal(err)
	}
	c, err := store.CreateCase(t.Context(), ws, "ana", evidence.Case{Title: "Orders", ProjectID: pid, TakeSource: evidence.SourceUpload,
		Take: json.RawMessage(`{"version":1,"title":"t","base_url":"https://staging.example.com","steps":[{"kind":"goto","url":"/"}]}`)})
	if err != nil {
		t.Fatal(err)
	}
	b, err := store.CreateBatch(t.Context(), ws, "ana", evidence.BatchSpec{EnvironmentID: env.ID, CaseIDs: []string{c.ID}})
	if err != nil {
		t.Fatal(err)
	}
	if ok, serr := store.StartBatch(t.Context(), b.ID, "pod"); !ok || serr != nil {
		t.Fatalf("start %v %v", ok, serr)
	}
	run, err := store.ClaimNextRun(t.Context(), ws, b.ID)
	if err != nil || run == nil {
		t.Fatalf("claim %v %v", run, err)
	}
	if _, err = store.FinishRun(t.Context(), ws, b.ID, run.ID, evidence.RunResult{Status: evidence.RunPass}); err != nil {
		t.Fatal(err)
	}
	home := evidence.PageVisit{URL: "https://staging.example.com/", Fingerprint: "a1"}
	home.Via.Kind = "goto"
	orders := evidence.PageVisit{URL: "https://staging.example.com/orders/7", Fingerprint: "b2"}
	orders.Via.Kind, orders.Via.Target = "click", "Orders"
	if err = store.RecordScreens(t.Context(), ws, run.ID, []evidence.PageVisit{home, orders}); err != nil {
		t.Fatal(err)
	}

	for _, base := range []string{"/evidence/projects/" + pid + "/map", "/evidence/tasks/" + taskID + "/map"} {
		w := doAuth(t, h, http.MethodGet, base+"?environment="+env.ID, token, nil)
		o := decode[evidence.MapOverview](t, w)
		if w.Code != http.StatusOK || len(o.Screens) != 2 || o.Screens[0].Here != evidence.HereVerified {
			t.Fatalf("%s: %d %s", base, w.Code, w.Body)
		}
		w = doAuth(t, h, http.MethodGet, base+"/screen?path=/orders/3", token, nil)
		if d := decode[evidence.ScreenDetail](t, w); w.Code != http.StatusOK || len(d.In) != 1 || d.In[0].Path != "/" {
			t.Fatalf("%s screen: %d %s", base, w.Code, w.Body)
		}
		w = doAuth(t, h, http.MethodGet, base+"/route?from=/&to=/orders/1", token, nil)
		if r := decode[struct {
			Found bool                 `json:"found"`
			Steps []evidence.RouteStep `json:"steps"`
		}](t, w); !r.Found || len(r.Steps) != 1 || r.Steps[0].Action != "click Orders" {
			t.Fatalf("%s route: %s", base, w.Body)
		}
		w = doAuth(t, h, http.MethodGet, base+"/coverage?environment=other", token, nil)
		if cov := decode[evidence.MapCoverage](t, w); len(cov.NotVerifiedHere) != 2 {
			t.Fatalf("%s coverage: %s", base, w.Body)
		}
	}
	if w := doAuth(t, h, http.MethodGet, "/evidence/projects/"+pid+"/map/screen?path=/nope", token, nil); w.Code != http.StatusNotFound {
		t.Fatalf("unknown screen: %d", w.Code)
	}
}
