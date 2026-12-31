package task

import (
	"context"
	"testing"
)

func TestHeldLaunchMovesOnOnlyFromItsStage(t *testing.T) {
	d, store := newStageTestDispatcher(t, customBoard())
	ctx := context.Background()
	tk := &Task{WorkspaceID: testWS, Title: "replayed", Stage: "build"}
	if err := store.Create(ctx, tk); err != nil {
		t.Fatal(err)
	}
	note := NoteOf("task.comments.library_replay_all_passed", "count", 2)

	d.AdvanceHeld(ctx, tk.ID, "verify", note)
	d.ReleaseHeld(ctx, tk.ID, "verify", note)
	if after, _ := store.Get(ctx, tk.ID); after.Stage != "build" || len(after.Comments) != 0 {
		t.Fatalf("a hold for another stage moved the task: %q, %d comments", after.Stage, len(after.Comments))
	}

	d.AdvanceHeld(ctx, tk.ID, "build", note)
	after, _ := store.Get(ctx, tk.ID)
	if after.Stage != "verify" {
		t.Fatalf("stage = %q, want verify", after.Stage)
	}
	if got := lastCommentIn(t, store, tk.ID, "en"); got == "" {
		t.Fatal("the task does not say why it moved without its agent")
	}
}
