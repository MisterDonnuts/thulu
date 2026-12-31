package chatruntime

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestATurnIsCutOnlyAfterItGoesQuiet(t *testing.T) {
	m := NewManager(nil, nil, nil, ManagerConfig{})
	if m.KeepTurnAlive("c1") {
		t.Fatal("a chat with no turn kept alive")
	}
	if err := m.BeginTurn("c1"); err != nil {
		t.Fatal(err)
	}
	clock, held := m.clockFor("c1")
	if !held {
		t.Fatal("the turn's slot does not hold its clock")
	}
	ctx, cut := context.WithCancelCause(t.Context())
	defer cut(nil)
	go clock.watch(ctx, 80*time.Millisecond, cut)

	for range 12 {
		time.Sleep(20 * time.Millisecond)
		if !m.KeepTurnAlive("c1") {
			t.Fatal("the running turn refused a sign of life")
		}
	}
	if ctx.Err() != nil {
		t.Fatalf("a busy turn was cut: %v", context.Cause(ctx))
	}
	select {
	case <-ctx.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("a quiet turn was never cut")
	}
	if err := turnStopped(ctx, context.Canceled, 5*time.Minute, 30*time.Minute); err == nil || !errors.Is(context.Cause(ctx), errTurnIdle) {
		t.Fatalf("cut for %v, told %v", context.Cause(ctx), err)
	}
	m.EndTurn("c1")
	if m.KeepTurnAlive("c1") {
		t.Fatal("a sign of life reached a turn that ended")
	}
}
