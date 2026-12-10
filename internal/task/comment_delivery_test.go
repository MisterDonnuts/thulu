package task

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/types"
)

// notLiveNotes are Thulu's replies in thread that say the running agent will not read it live.
func notLiveNotes(t *testing.T, store *Store, taskID, thread string) []Comment {
	t.Helper()
	comments, err := store.ListComments(t.Context(), taskID)
	if err != nil {
		t.Fatalf("comments: %v", err)
	}
	var out []Comment
	for _, c := range comments {
		if c.ParentID == thread && c.Source == SourceSystem && strings.HasPrefix(c.Key, "task.comments.not_live_") {
			out = append(out, c)
		}
	}
	return out
}

func newDeliveryTask(t *testing.T, store *Store) *Task {
	t.Helper()
	tk := &Task{WorkspaceID: testWS, Title: "task", Stage: types.StageInProgress,
		StageAssignments: map[Stage]string{types.StageInProgress: "developer"}}
	if err := store.Create(t.Context(), tk); err != nil {
		t.Fatalf("create: %v", err)
	}
	return tk
}

func steeredText(t *testing.T, l *convLauncher, i int) string {
	t.Helper()
	msgs := l.steeredMessages()
	if len(msgs) <= i {
		t.Fatalf("steered %d payloads, want at least %d", len(msgs), i+1)
	}
	var sent struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal([]byte(msgs[i]), &sent); err != nil {
		t.Fatalf("payload %s: %v", msgs[i], err)
	}
	return sent.Text
}

// A reply reaches the run with the comment that opened its thread: "yes, do that" alone tells the
// agent nothing.
func TestDeliverCommentGivesAReplyItsThread(t *testing.T) {
	d, store, l := newConvDispatcher(t)
	tk := newDeliveryTask(t, store)
	full := liveRun(t, store, l, tk.ID, "ctr-live")
	d.steerable.Store("ctr-live", true)

	root, err := store.AddComment(t.Context(), tk.ID, SourceAgent, "developer", "Should the export include archived rows?")
	if err != nil {
		t.Fatal(err)
	}
	reply, err := store.AddReply(t.Context(), tk.ID, root.ID, SourceUser, "ana", "yes, all of them")
	if err != nil {
		t.Fatal(err)
	}
	res, err := d.DeliverComment(t.Context(), full, reply, CommentRouting{})
	if err != nil {
		t.Fatalf("DeliverComment: %v", err)
	}
	if res.Delivery != DeliverySteered || res.Agent != "developer" {
		t.Fatalf("result = %+v, want steered to developer", res)
	}
	text := steeredText(t, l, 0)
	for _, want := range []string{"ana replied in a thread developer started", "> Should the export include archived rows?", "> yes, all of them"} {
		if !strings.Contains(text, want) {
			t.Errorf("notice %q is missing %q", text, want)
		}
	}
	if notes := notLiveNotes(t, store, tk.ID, root.ID); len(notes) != 0 {
		t.Errorf("a steered reply got a note: %+v", notes)
	}
}

func TestReplyNoticeClipsALongRoot(t *testing.T) {
	root := &Comment{Author: "reviewer", Body: strings.Repeat("a", replyRootRunes+50)}
	got := replyNotice("ana", root, "ok")
	if strings.Contains(got, strings.Repeat("a", replyRootRunes+1)) || !strings.Contains(got, strings.Repeat("a", replyRootRunes)+"…") {
		t.Errorf("the root is not clipped to %d runes: %q", replyRootRunes, got)
	}
}

// A run that cannot take messages: the person learns in the thread, once per run.
func TestDeliverCommentNotesAnUnsteerableRunOncePerThreadAndRun(t *testing.T) {
	d, store, l := newConvDispatcher(t)
	tk := newDeliveryTask(t, store)
	full := liveRun(t, store, l, tk.ID, "ctr-plain")

	c := postComment(t, store, tk.ID, "ana", "the endpoint returns 500")
	res, err := d.DeliverComment(t.Context(), full, c, CommentRouting{})
	if err != nil {
		t.Fatalf("DeliverComment: %v", err)
	}
	if res.Delivery != DeliveryThread {
		t.Fatalf("delivery = %q, want thread", res.Delivery)
	}
	notes := notLiveNotes(t, store, tk.ID, c.ID)
	if len(notes) != 1 || notes[0].Key != noteNotLiveUnsteerable || !strings.Contains(notes[0].Body, "**developer**") {
		t.Fatalf("notes = %+v, want one unsteerable note naming developer", notes)
	}
	if notes[0].Meta == nil || notes[0].Meta.RunID != "ctr-plain" {
		t.Errorf("note meta = %+v, want the run id", notes[0].Meta)
	}

	again, err := store.AddReply(t.Context(), tk.ID, c.ID, SourceUser, "ana", "also with an empty body")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.DeliverComment(t.Context(), full, again, CommentRouting{}); err != nil {
		t.Fatal(err)
	}
	if n := len(notLiveNotes(t, store, tk.ID, c.ID)); n != 1 {
		t.Errorf("notes after a second reply in the same run = %d, want 1", n)
	}

	next := liveRun(t, store, l, tk.ID, "ctr-next")
	third, err := store.AddReply(t.Context(), tk.ID, c.ID, SourceUser, "ana", "still failing")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.DeliverComment(t.Context(), next, third, CommentRouting{}); err != nil {
		t.Fatal(err)
	}
	if n := len(notLiveNotes(t, store, tk.ID, c.ID)); n != 2 {
		t.Errorf("notes after a reply to the next run = %d, want 2", n)
	}
	if got := len(l.steeredMessages()); got != 0 {
		t.Errorf("steered %d payloads into runs that are not armed", got)
	}
}

func TestDeliverCommentNotesARefusedSteer(t *testing.T) {
	d, store, l := newConvDispatcher(t)
	tk := newDeliveryTask(t, store)
	full := liveRun(t, store, l, tk.ID, "ctr-live")
	d.steerable.Store("ctr-live", true)
	l.steerFn = func() error { return context.DeadlineExceeded }

	c := postComment(t, store, tk.ID, "ana", "no llega")
	res, err := d.DeliverComment(t.Context(), full, c, CommentRouting{})
	if err != nil || res.Delivery != DeliveryThread {
		t.Fatalf("result = %+v, %v; want thread", res, err)
	}
	if notes := notLiveNotes(t, store, tk.ID, c.ID); len(notes) != 1 || notes[0].Key != noteNotLiveRefused {
		t.Errorf("notes = %+v, want one refused note", notes)
	}
}

// With no run, only a comment meant for an agent that no agent answers gets the note: a remark on an
// idle task is addressed to nobody.
func TestDeliverCommentWithNoRunNotesOnlyWhatWasMeantForAnAgent(t *testing.T) {
	d, store, l := newConvDispatcher(t)
	tk := newDeliveryTask(t, store)
	idle, err := store.Get(t.Context(), tk.ID)
	if err != nil {
		t.Fatal(err)
	}

	remark := postComment(t, store, tk.ID, "ana", "recordar el changelog")
	if _, err := d.DeliverComment(t.Context(), idle, remark, CommentRouting{}); err != nil {
		t.Fatal(err)
	}
	if notes := notLiveNotes(t, store, tk.ID, remark.ID); len(notes) != 0 {
		t.Errorf("a plain remark on an idle task got %d notes", len(notes))
	}

	explicit := postComment(t, store, tk.ID, "ana", "please also cover the CLI")
	if _, err := d.DeliverComment(t.Context(), idle, explicit, CommentRouting{Explicit: true}); err != nil {
		t.Fatal(err)
	}
	if notes := notLiveNotes(t, store, tk.ID, explicit.ID); len(notes) != 1 || notes[0].Key != noteNotLiveNoRun {
		t.Errorf("an explicit notify with no run: notes = %+v, want one no-run note", notes)
	}

	root, err := store.AddComment(t.Context(), tk.ID, SourceAgent, "developer", "Which locale is the default?")
	if err != nil {
		t.Fatal(err)
	}
	reply, err := store.AddReply(t.Context(), tk.ID, root.ID, SourceUser, "ana", "es-AR")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.DeliverComment(t.Context(), idle, reply, CommentRouting{AgentAnswers: true}); err != nil {
		t.Fatal(err)
	}
	if notes := notLiveNotes(t, store, tk.ID, root.ID); len(notes) != 0 {
		t.Errorf("a reply a mention run answers got %d notes", len(notes))
	}
	if _, err := d.DeliverComment(t.Context(), idle, reply, CommentRouting{}); err != nil {
		t.Fatal(err)
	}
	if notes := notLiveNotes(t, store, tk.ID, root.ID); len(notes) != 1 || notes[0].Key != noteNotLiveNoRun {
		t.Errorf("a reply to an agent nobody answers: notes = %+v, want one no-run note", notes)
	}
	if got := len(l.launches()); got != 0 {
		t.Errorf("a comment launched %d runs", got)
	}
}

// While the auditor works the current run is the auditor's: it reads no messages, and the comment is
// not offered to it.
func TestLiveStageRunLeavesTheAuditorOut(t *testing.T) {
	d, store, l := newConvDispatcher(t)
	tk := newDeliveryTask(t, store)
	full := liveRun(t, store, l, tk.ID, "ctr-audit")
	if !d.LiveStageRun(full) {
		t.Fatal("a live run with no instance is not a stage run")
	}
	inst := "developer-audit-" + tk.ID + "-in_progress-17"
	if _, err := store.Update(t.Context(), tk.ID, Patch{CurrentInstance: &inst}); err != nil {
		t.Fatal(err)
	}
	audited, err := store.Get(t.Context(), tk.ID)
	if err != nil {
		t.Fatal(err)
	}
	if d.LiveStageRun(audited) {
		t.Error("the auditor's run counts as the stage run")
	}
}

// steerLookupLauncher answers from the run, as Docker (container env) and the runner launcher (job
// spec) do after a restart.
type steerLookupLauncher struct {
	*convLauncher
	armed map[string]bool
}

func (l *steerLookupLauncher) RunSteerable(_ context.Context, runID string) bool {
	return l.armed[runID]
}

// The arming a launch makes lives in memory; a run that outlived a daemon restart is still read from
// the launcher, or every message to it would queue while it reads its queue.
func TestARunThatOutlivedARestartStaysSteerable(t *testing.T) {
	_, store, conv := newConvDispatcher(t)
	l := &steerLookupLauncher{convLauncher: conv, armed: map[string]bool{"ctr-old": true}}
	d := NewDispatcher(store, l, nil, nil, nil)
	tk := newDeliveryTask(t, store)
	full := liveRun(t, store, conv, tk.ID, "ctr-old")

	if running, steerable := d.SteerState(full); !running || !steerable {
		t.Fatalf("SteerState = (%t, %t), want a running, steerable run", running, steerable)
	}
	res, err := d.Converse(t.Context(), full, "use the staging DB", "ana", false)
	if err != nil {
		t.Fatalf("Converse: %v", err)
	}
	if res.Delivery != DeliverySteered {
		t.Errorf("delivery = %q, want steered", res.Delivery)
	}
	c := postComment(t, store, tk.ID, "ana", "and the seed data")
	if res, err := d.DeliverComment(t.Context(), full, c, CommentRouting{}); err != nil || res.Delivery != DeliverySteered {
		t.Errorf("comment = %+v, %v; want steered", res, err)
	}

	plain := liveRun(t, store, conv, tk.ID, "ctr-plain")
	if _, steerable := d.SteerState(plain); steerable {
		t.Error("a run the launcher says is not armed reads as steerable")
	}
}
