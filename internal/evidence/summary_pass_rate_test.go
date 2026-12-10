package evidence_test

import (
	"context"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/evidence"
	"github.com/MisterDonnuts/thulu/internal/project"
)

// runSpec queues one batch and finishes each of its runs with res.
func runSpec(t *testing.T, s *evidence.Store, ws string, spec evidence.BatchSpec, res evidence.RunResult) {
	t.Helper()
	ctx := context.Background()
	b, err := s.CreateBatch(ctx, ws, "ana", spec)
	if err != nil {
		t.Fatal(err)
	}
	if ok, err := s.StartBatch(ctx, b.ID, "pod"); !ok || err != nil {
		t.Fatalf("start: %v %v", ok, err)
	}
	for {
		run, err := s.ClaimNextRun(ctx, ws, b.ID)
		if err != nil {
			t.Fatal(err)
		}
		if run == nil {
			break
		}
		if _, err = s.FinishRun(ctx, ws, b.ID, run.ID, res); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.CloseBatch(ctx, b.ID, ""); err != nil {
		t.Fatal(err)
	}
}

// "Pasaron, últimos 30 días" counts the runs Resumen lists as failing: a library Correr ahora
// (no collection), a collection deleted since ("Sus corridas quedan en Corridas"), and a
// project's case on a workspace environment. Another project's runs stay out.
func TestPassRateCountsEveryLibraryRunOfTheProject(t *testing.T) {
	s, ps := newStores(t)
	ctx := context.Background()
	mustProject(t, s.DB(), "ws", "p1", "shop", "")
	mustProject(t, s.DB(), "ws", "p2", "blog", "")
	staging := mustProjectEnv(t, s, ps, "ws", "p1", project.EnvironmentInput{Name: "staging", URL: "https://s.example.com"})
	other := mustProjectEnv(t, s, ps, "ws", "p2", project.EnvironmentInput{Name: "staging", URL: "https://b.example.com"})
	legacy := mustEnv(t, s, "ws", "Site")
	newCase := func(projectID string) *evidence.Case {
		t.Helper()
		c, err := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "c", ProjectID: projectID, Take: mustTake(t),
			TakeSource: evidence.SourceUpload})
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	login, cart, blog := newCase("p1"), newCase("p1"), newCase("p2")
	pass := evidence.RunResult{Status: evidence.RunPass, Checks: []evidence.Check{{Label: "ok", Pass: true, Measured: true}}}
	fail := evidence.RunResult{Status: evidence.RunFail, Checks: []evidence.Check{{Label: "ok", Pass: false, Measured: true}}}
	rate := func() evidence.PassRate {
		t.Helper()
		sum, err := s.LibrarySummary(ctx, "ws", "p1", time.Now())
		if err != nil {
			t.Fatal(err)
		}
		return sum.PassRate30d
	}

	// Correr ahora from the Biblioteca: no collection.
	runSpec(t, s, "ws", evidence.BatchSpec{EnvironmentID: staging.ID, CaseIDs: []string{login.ID}}, pass)
	runSpec(t, s, "ws", evidence.BatchSpec{EnvironmentID: staging.ID, CaseIDs: []string{cart.ID}}, fail)
	if got := rate(); got.Passed != 1 || got.Total != 2 {
		t.Fatalf("library runs: %+v", got)
	}

	// A collection's run keeps counting after the collection is deleted.
	col, err := s.CreateCollection(ctx, "ws", "ana", "p1", evidence.CollectionInput{Name: "Tmp",
		CaseIDs: []string{login.ID}, EnvironmentIDs: []string{staging.ID}})
	if err != nil {
		t.Fatal(err)
	}
	runSpec(t, s, "ws", evidence.BatchSpec{EnvironmentID: staging.ID, CaseIDs: []string{login.ID}, CollectionID: col.ID}, fail)
	if got := rate(); got.Passed != 1 || got.Total != 3 {
		t.Fatalf("with the collection's run: %+v", got)
	}
	if err = s.DeleteCollection(ctx, "ws", col.ID); err != nil {
		t.Fatal(err)
	}
	if got := rate(); got.Passed != 1 || got.Total != 3 {
		t.Fatalf("after deleting the collection: %+v", got)
	}

	// The project's case on a workspace environment counts; another project's run does not.
	runSpec(t, s, "ws", evidence.BatchSpec{EnvironmentID: legacy.ID, CaseIDs: []string{cart.ID}}, pass)
	runSpec(t, s, "ws", evidence.BatchSpec{EnvironmentID: other.ID, CaseIDs: []string{blog.ID}}, fail)
	if got := rate(); got.Passed != 2 || got.Total != 4 {
		t.Fatalf("workspace environment and another project: %+v", got)
	}
}

// The projects card and the Biblioteca tab count the same cases: an archived case keeps its project
// listed but counts neither as a library case nor as a passing one.
func TestProjectLibraryStatsLeaveArchivedCasesOut(t *testing.T) {
	s, _ := newStores(t)
	ctx := context.Background()
	mustProject(t, s.DB(), "ws", "p1", "shop", "")
	mustProject(t, s.DB(), "ws", "p2", "blog", "")
	newCase := func(projectID string) *evidence.Case {
		t.Helper()
		c, err := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "c", ProjectID: projectID, Take: mustTake(t),
			TakeSource: evidence.SourceUpload})
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	newCase("p1")
	gone := newCase("p1")
	only := newCase("p2")
	archived := evidence.StateArchived
	for _, id := range []string{gone.ID, only.ID} {
		if _, err := s.UpdateCase(ctx, "ws", id, "ana", evidence.CasePatch{State: &archived}); err != nil {
			t.Fatal(err)
		}
	}
	stats, err := s.ProjectLibraryStats(ctx, "ws")
	if err != nil {
		t.Fatal(err)
	}
	if st := stats["p1"]; st == nil || st.LibraryCases != 1 {
		t.Fatalf("p1: %+v", st)
	}
	if st := stats["p2"]; st == nil || st.LibraryCases != 0 {
		t.Fatalf("p2 must stay listed with 0 cases: %+v", st)
	}
}
