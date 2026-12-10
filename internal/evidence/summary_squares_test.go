package evidence_test

import (
	"context"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/evidence"
)

// Resumen draws a queued or running batch apart from a result: its square carries the status.
func TestSummarySquareCarriesBatchStatus(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	mustProject(t, s.DB(), "ws", "p1", "shop", "")
	cases := []*evidence.Case{}
	for range 2 {
		c, err := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "c", ProjectID: "p1", Take: mustTake(t),
			TakeSource: evidence.SourceUpload})
		if err != nil {
			t.Fatal(err)
		}
		cases = append(cases, c)
	}
	e := mustEnv(t, s, "ws", "Site")
	col, err := s.CreateCollection(ctx, "ws", "ana", "p1", evidence.CollectionInput{Name: "All",
		Mode: evidence.ModeAll, EnvironmentIDs: []string{e.ID}})
	if err != nil {
		t.Fatal(err)
	}
	svc := &evidence.Service{Store: s}
	bs, errs := svc.RunCollection(ctx, "ws", "ana", col, nil, evidence.TriggerManual, "", "")
	if len(errs) != 0 || len(bs) != 1 || bs[0].Total != len(cases) {
		t.Fatalf("run: %+v %+v", bs, errs)
	}
	b := bs[0]
	last := func() *evidence.Square {
		t.Helper()
		sum, err := s.LibrarySummary(ctx, "ws", "p1", time.Now())
		if err != nil {
			t.Fatal(err)
		}
		if len(sum.Rows) != 1 || sum.Rows[0].Last == nil {
			t.Fatalf("rows: %+v", sum.Rows)
		}
		return sum.Rows[0].Last
	}
	if sq := last(); sq.Status != evidence.BatchQueued {
		t.Fatalf("queued batch square: %+v", sq)
	}
	if ok, err := s.StartBatch(ctx, b.ID, "pod"); !ok || err != nil {
		t.Fatalf("start: %v %v", ok, err)
	}
	pass := evidence.RunResult{Status: evidence.RunPass, Checks: []evidence.Check{{Label: "ok", Pass: true, Measured: true}}}
	run, err := s.ClaimNextRun(ctx, "ws", b.ID)
	if err != nil || run == nil {
		t.Fatalf("claim: %+v %v", run, err)
	}
	if _, err = s.FinishRun(ctx, "ws", b.ID, run.ID, pass); err != nil {
		t.Fatal(err)
	}
	// One of two passed so far: the count reads like a partial pass unless the status says running.
	if sq := last(); sq.Status != evidence.BatchRunning || sq.Passed != 1 || sq.Total != 2 {
		t.Fatalf("running batch square: %+v", sq)
	}
	for {
		run, err = s.ClaimNextRun(ctx, "ws", b.ID)
		if err != nil {
			t.Fatal(err)
		}
		if run == nil {
			break
		}
		if _, err = s.FinishRun(ctx, "ws", b.ID, run.ID, pass); err != nil {
			t.Fatal(err)
		}
	}
	if err = s.CloseBatch(ctx, b.ID, ""); err != nil {
		t.Fatal(err)
	}
	if sq := last(); sq.Status != evidence.BatchDone || sq.Kind != "ok" || sq.Passed != 2 {
		t.Fatalf("finished batch square: %+v", sq)
	}
}
