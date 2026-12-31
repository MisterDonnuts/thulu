package assistant_test

import (
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/assistant"
	"github.com/MisterDonnuts/thulu/internal/testpg"
)

func newStore(t *testing.T) *assistant.Store {
	t.Helper()
	st, err := assistant.NewStore(testpg.New(t))
	if err != nil {
		t.Fatal(err)
	}
	return st
}

func TestEnsureRecipientKeepsAnExistingConfig(t *testing.T) {
	st := newStore(t)
	ctx := t.Context()
	if _, err := st.Get(ctx, "ws"); !errors.Is(err, assistant.ErrNotFound) {
		t.Fatalf("Get before any config = %v, want ErrNotFound", err)
	}
	if err := st.EnsureRecipient(ctx, "ws", "user:1", "ana@example.com"); err != nil {
		t.Fatal(err)
	}
	if err := st.EnsureRecipient(ctx, "ws", "user:2", "bo@example.com"); err != nil {
		t.Fatal(err)
	}
	cfg, err := st.Get(ctx, "ws")
	if err != nil {
		t.Fatal(err)
	}
	if cfg.RecipientOwner != "user:1" || cfg.RunsPerDay != assistant.DefaultRunsPerDay || cfg.MsgsPerHour != assistant.DefaultMsgsPerHour ||
		cfg.AnswersPerTask != assistant.DefaultAnswersPerTask {
		t.Fatalf("config = %+v, want the first recipient and the default limits", cfg)
	}
	cfg, err = st.PutSettings(ctx, "ws", assistant.Settings{RecipientOwner: "user:2", RecipientName: "bo@example.com", MaxRole: "developer", RunsPerDay: 10, AnswersPerTask: 5})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.RecipientOwner != "user:2" || cfg.MaxRole != "developer" || cfg.RunsPerDay != 10 || cfg.MsgsPerHour != assistant.DefaultMsgsPerHour ||
		cfg.AnswersPerTask != 5 {
		t.Fatalf("after PutSettings = %+v", cfg)
	}
}

func TestEventsQueueUntilAWakeClaimsThem(t *testing.T) {
	st := newStore(t)
	ctx := t.Context()
	if err := st.AddEvent(ctx, "nobody", assistant.Event{Kind: "question.asked"}); err != nil {
		t.Fatalf("an event for a workspace without an assistant is dropped, not an error: %v", err)
	}
	if err := st.EnsureRecipient(ctx, "ws", "user:1", "ana"); err != nil {
		t.Fatal(err)
	}
	first := time.Now().Add(-5 * time.Minute).UTC()
	for i := range assistant.MaxPendingEvents + 3 {
		at := first.Add(time.Duration(i) * time.Second)
		if err := st.AddEvent(ctx, "ws", assistant.Event{Kind: "question.asked", TaskID: fmt.Sprint(i), At: at}); err != nil {
			t.Fatal(err)
		}
	}
	cfg, _ := st.Get(ctx, "ws")
	if cfg.PendingSince == nil || !cfg.PendingSince.Equal(first.Truncate(time.Microsecond)) {
		t.Fatalf("pending_since = %v, want the first event's time %v", cfg.PendingSince, first)
	}
	if len(cfg.PendingEvents) != assistant.MaxPendingEvents || cfg.DroppedEvents != 3 || cfg.PendingEvents[0].TaskID != "3" {
		t.Fatalf("queue = %d events, %d dropped, oldest %q; want the newest %d and 3 dropped",
			len(cfg.PendingEvents), cfg.DroppedEvents, cfg.PendingEvents[0].TaskID, assistant.MaxPendingEvents)
	}

	if _, err := st.SetWake(ctx, "ws", time.Now().Add(time.Hour), "re-insist", false); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	events, dropped, reason, err := st.Claim(ctx, "ws", false, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != assistant.MaxPendingEvents || dropped != 3 || reason != "" {
		t.Fatalf("Claim = %d events, %d dropped, reason %q", len(events), dropped, reason)
	}
	cfg, _ = st.Get(ctx, "ws")
	if len(cfg.PendingEvents) != 0 || cfg.PendingSince != nil || cfg.LastWakeAt == nil {
		t.Fatalf("after Claim = %+v, want an empty queue and last_wake_at", cfg)
	}
	if cfg.WakeAt == nil || cfg.WakeReason != "re-insist" {
		t.Fatal("an event wake-up must leave the wake-up the assistant asked for")
	}
	if _, _, reason, err = st.Claim(ctx, "ws", true, now); err != nil || reason != "re-insist" {
		t.Fatalf("requested Claim reason = %q, %v", reason, err)
	}
	if cfg, _ = st.Get(ctx, "ws"); cfg.WakeAt != nil {
		t.Fatal("the requested wake-up must be consumed")
	}
}

func TestStartedSinceCountsOnlyWakesThatReachedTheAgent(t *testing.T) {
	st := newStore(t)
	ctx := t.Context()
	for _, status := range []string{assistant.WakeStarted, assistant.WakeSkipped, assistant.WakeFailed, assistant.WakeStarted} {
		if _, err := st.RecordWake(ctx, assistant.Wake{WorkspaceID: "ws", Cause: assistant.CauseEvents, Status: status}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := st.RecordWake(ctx, assistant.Wake{WorkspaceID: "ws", Cause: assistant.CauseEvents, Status: assistant.WakeStarted,
		CreatedAt: time.Now().Add(-25 * time.Hour)}); err != nil {
		t.Fatal(err)
	}
	n, err := st.StartedSince(ctx, "ws", time.Now().Add(-24*time.Hour))
	if err != nil || n != 2 {
		t.Fatalf("StartedSince = %d, %v; want 2", n, err)
	}
	wakes, more, err := st.ListWakes(ctx, "ws", 3, "")
	if err != nil || len(wakes) != 3 || !more {
		t.Fatalf("ListWakes = %d, more %v, %v", len(wakes), more, err)
	}
}

func TestListWakesPagesBackToTheFirstOne(t *testing.T) {
	st := newStore(t)
	ctx := t.Context()
	at := time.Now().UTC().Truncate(time.Second)
	want := []string{"w5", "w4", "w3", "w2", "w1"}
	for i := range want {
		when := at.Add(time.Duration(-i) * time.Minute)
		if want[i] == "w3" {
			when = at.Add(-time.Minute)
		}
		if _, err := st.RecordWake(ctx, assistant.Wake{ID: want[i], WorkspaceID: "ws", Cause: assistant.CauseEvents,
			Status: assistant.WakeStarted, CreatedAt: when}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := st.RecordWake(ctx, assistant.Wake{ID: "other", WorkspaceID: "ws2", Cause: assistant.CauseEvents,
		Status: assistant.WakeStarted, CreatedAt: at.Add(-time.Hour)}); err != nil {
		t.Fatal(err)
	}
	var got []string
	before := ""
	for range want {
		page, more, err := st.ListWakes(ctx, "ws", 2, before)
		if err != nil {
			t.Fatal(err)
		}
		for _, w := range page {
			got = append(got, w.ID)
		}
		if !more {
			break
		}
		before = page[len(page)-1].ID
	}
	if !slices.Equal(got, want) {
		t.Fatalf("pages = %v, want %v", got, want)
	}
	for _, gone := range []string{"pruned", "other"} {
		if page, more, err := st.ListWakes(ctx, "ws", 2, gone); err != nil || len(page) != 0 || more {
			t.Fatalf("before %q = %v, more %v, %v; want an empty last page", gone, page, more, err)
		}
	}
}

func TestNotesAreCapped(t *testing.T) {
	st := newStore(t)
	ctx := t.Context()
	if err := st.SetNotes(ctx, "ws", "x"); !errors.Is(err, assistant.ErrNotFound) {
		t.Fatalf("notes without a config = %v, want ErrNotFound", err)
	}
	_ = st.EnsureRecipient(ctx, "ws", "user:1", "ana")
	if err := st.SetNotes(ctx, "ws", string(make([]byte, assistant.MaxNotes+1))); err == nil {
		t.Fatal("notes over the cap must be refused")
	}
	if err := st.SetNotes(ctx, "ws", "asked ana at 10:00"); err != nil {
		t.Fatal(err)
	}
	if cfg, _ := st.Get(ctx, "ws"); cfg.Notes != "asked ana at 10:00" || cfg.NotesUpdatedAt == nil {
		t.Fatalf("notes = %q", cfg.Notes)
	}
}

func TestAFirmWakeUpIsOnlyReplacedByAnother(t *testing.T) {
	st := newStore(t)
	ctx := t.Context()
	if err := st.EnsureRecipient(ctx, "ws", "user:1", "ana"); err != nil {
		t.Fatal(err)
	}
	at := time.Now().Add(time.Hour)
	if _, err := st.SetWake(ctx, "ws", at, "remind ana", true); err != nil {
		t.Fatal(err)
	}
	if kept, err := st.SetWake(ctx, "ws", at.Add(time.Hour), "look again", false); err != nil || !kept {
		t.Fatalf("a plain wake-up over a firm one: kept %v, %v; want kept", kept, err)
	}
	if cfg, _ := st.Get(ctx, "ws"); cfg.WakeReason != "remind ana" || !cfg.WakeFirm {
		t.Fatalf("the promise is gone: %+v", cfg)
	}
	if kept, err := st.SetWake(ctx, "ws", at, "remind ana twice", true); err != nil || kept {
		t.Fatalf("a firm wake-up over a firm one: kept %v, %v; want replaced", kept, err)
	}
	if _, err := st.SetWake(ctx, "nobody", at, "x", false); err == nil {
		t.Fatal("a workspace without an assistant has no wake-up to set")
	}
}

func TestRestoreGivesBackWhatAFailedWakeClaimed(t *testing.T) {
	st := newStore(t)
	ctx := t.Context()
	if err := st.EnsureRecipient(ctx, "ws", "user:1", "ana"); err != nil {
		t.Fatal(err)
	}
	old := []assistant.Event{{Kind: "question.asked", TaskID: "old", At: time.Now()}}
	if err := st.AddEvent(ctx, "ws", assistant.Event{Kind: "question.asked", TaskID: "new"}); err != nil {
		t.Fatal(err)
	}
	retry := time.Now().Add(15 * time.Minute)
	if err := st.Restore(ctx, "ws", old, 2, retry, "remind ana", true); err != nil {
		t.Fatal(err)
	}
	cfg, _ := st.Get(ctx, "ws")
	if len(cfg.PendingEvents) != 2 || cfg.PendingEvents[0].TaskID != "old" || cfg.DroppedEvents != 2 {
		t.Fatalf("queue = %+v, %d dropped; want the claimed event first", cfg.PendingEvents, cfg.DroppedEvents)
	}
	if cfg.WakeAt == nil || cfg.WakeReason != "remind ana" || !cfg.WakeFirm {
		t.Fatalf("the promised wake-up is retried as promised: %+v", cfg)
	}
	if err := st.Restore(ctx, "ws", nil, 0, retry.Add(time.Hour), "other", false); err != nil {
		t.Fatal(err)
	}
	if cfg, _ = st.Get(ctx, "ws"); cfg.WakeReason != "remind ana" || !cfg.WakeFirm {
		t.Fatalf("a wake-up already set stays: %+v", cfg)
	}
}

func TestQuietHours(t *testing.T) {
	at := func(hhmm string) time.Time {
		v, err := time.Parse("2006-01-02 15:04", "2026-01-10 "+hhmm)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	night := assistant.Config{QuietStart: "22:00", QuietEnd: "08:00", Timezone: "UTC"}
	noon := assistant.Config{QuietStart: "12:00", QuietEnd: "13:00", Timezone: "UTC"}
	cases := []struct {
		cfg  assistant.Config
		now  string
		want string
	}{
		{night, "21:59", ""},
		{night, "22:00", "2026-01-11 08:00"},
		{night, "03:00", "2026-01-10 08:00"},
		{night, "08:00", ""},
		{noon, "12:30", "2026-01-10 13:00"},
		{noon, "13:00", ""},
		{assistant.Config{}, "03:00", ""},
		{assistant.Config{QuietStart: "22:00", QuietEnd: "08:00", Timezone: "America/Argentina/Buenos_Aires"}, "10:00", "2026-01-10 11:00"},
	}
	for _, c := range cases {
		until, quiet := c.cfg.QuietUntil(at(c.now))
		got := ""
		if quiet {
			got = until.UTC().Format("2006-01-02 15:04")
		}
		if got != c.want {
			t.Errorf("%+v at %s: quiet until %q, want %q", c.cfg, c.now, got, c.want)
		}
	}
	for _, bad := range [][3]string{{"22:00", "", "UTC"}, {"22:00", "22:00", "UTC"}, {"25:00", "08:00", "UTC"}, {"22:00", "08:00", ""}, {"22:00", "08:00", "Mars/Base"}} {
		if assistant.ValidQuiet(bad[0], bad[1], bad[2]) == nil {
			t.Errorf("ValidQuiet(%v) accepted", bad)
		}
	}
}

func TestGoals(t *testing.T) {
	st := newStore(t)
	ctx := t.Context()
	g, err := st.CreateGoal(ctx, assistant.Goal{WorkspaceID: "ws", Title: " Shop ", BoardID: "b1"})
	if err != nil || g.Title != "Shop" || g.Status != assistant.GoalOpen {
		t.Fatalf("CreateGoal = %+v, %v", g, err)
	}
	if err := st.LinkGoalTasks(ctx, g.ID, "t1", "t2", "t1"); err != nil {
		t.Fatal(err)
	}
	if got, err := st.GetGoal(ctx, "ws", g.ID); err != nil || len(got.TaskIDs) != 2 {
		t.Fatalf("GetGoal = %+v, %v; want two tasks", got, err)
	}
	if _, err := st.GetGoal(ctx, "other", g.ID); err == nil {
		t.Fatal("another workspace reads the goal")
	}
	if on, err := st.OpenGoalOnBoard(ctx, "ws", "b1"); err != nil || on == nil || on.ID != g.ID {
		t.Fatalf("OpenGoalOnBoard = %+v, %v", on, err)
	}
	if _, err := st.CreateGoal(ctx, assistant.Goal{WorkspaceID: "ws", Title: "Blog", BoardID: "b1"}); err != nil {
		t.Fatal(err)
	}
	if on, err := st.OpenGoalOnBoard(ctx, "ws", "b1"); err != nil || on != nil {
		t.Fatalf("two open goals on a board name none: %+v, %v", on, err)
	}
	done, bad := assistant.GoalDone, "paused"
	if closed, err := st.UpdateGoal(ctx, "ws", g.ID, assistant.GoalPatch{Status: &done}); err != nil || closed.ClosedAt == nil {
		t.Fatalf("closing = %+v, %v", closed, err)
	}
	if _, err := st.UpdateGoal(ctx, "ws", g.ID, assistant.GoalPatch{Status: &bad}); err == nil {
		t.Fatal("an unknown status is refused")
	}
	if open, err := st.ListGoals(ctx, "ws", assistant.GoalOpen); err != nil || len(open) != 1 {
		t.Fatalf("open goals = %+v, %v; want one", open, err)
	}
	if err := st.DeleteByWorkspace(ctx, "ws"); err != nil {
		t.Fatal(err)
	}
	if all, _ := st.ListGoals(ctx, "ws", ""); len(all) != 0 {
		t.Fatalf("goals left after erasing the workspace: %+v", all)
	}
}

func TestListWakesOverTheCapSendsTheCap(t *testing.T) {
	st := newStore(t)
	ctx := t.Context()
	for range 25 {
		if _, err := st.RecordWake(ctx, assistant.Wake{WorkspaceID: "ws", Cause: assistant.CauseEvents, Status: assistant.WakeStarted}); err != nil {
			t.Fatal(err)
		}
	}
	for asked, want := range map[int]int{0: 20, 200: 25, 500: 25} {
		wakes, _, err := st.ListWakes(ctx, "ws", asked, "")
		if err != nil || len(wakes) != want {
			t.Errorf("limit %d = %d wake-ups, %v; want %d", asked, len(wakes), err, want)
		}
	}
}
