package runner

import (
	"testing"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

func TestEngineUpdateIsRepeatedUntilReportedFinished(t *testing.T) {
	s := newTestStore(t)
	ctx := t.Context()
	rn := register(t, s, "ws1", "laptop")
	first, err := s.RequestEngineUpdate(ctx, rn.RunnerID, "claude-code")
	if err != nil || first.ID == "" {
		t.Fatalf("request = %+v, %v", first, err)
	}
	if again, err := s.RequestEngineUpdate(ctx, rn.RunnerID, "claude-code"); err != nil || again.ID != first.ID {
		t.Errorf("a second click = %+v, %v; want the pending request", again, err)
	}
	report := func(id, state string) []EngineUpdate {
		t.Helper()
		inv := &Inventory{Engines: []EngineState{{Engine: "claude-code", Update: &EngineUpdateState{ID: id, State: state}}}}
		left, err := s.SettleEngineUpdates(ctx, rn.RunnerID, inv)
		if err != nil {
			t.Fatal(err)
		}
		return left
	}
	if left := report("older", EngineUpdateDone); len(left) != 1 {
		t.Errorf("another request's end settled this one: %+v", left)
	}
	if left := report(first.ID, EngineUpdateRunning); len(left) != 1 {
		t.Errorf("a running update must stay pending: %+v", left)
	}
	if left := report(first.ID, EngineUpdateFailed); len(left) != 0 {
		t.Errorf("left = %+v", left)
	}
	if list, err := s.EngineUpdates(ctx, rn.RunnerID); err != nil || len(list) != 0 {
		t.Errorf("pending = %+v, %v", list, err)
	}

	if err := s.Revoke(ctx, "ws1", rn.RunnerID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RequestEngineUpdate(ctx, rn.RunnerID, "claude-code"); apperr.KindOf(err) != apperr.KindNotFound {
		t.Errorf("a revoked runner: err = %v", err)
	}
}
