package evidence_test

import (
	"context"
	"fmt"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/evidence"
)

func TestNewCaseRecordings(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	e := mustEnv(t, s, "ws", "Staging")
	draft, err := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "Dark mode", ProjectID: "p1", State: evidence.StateDraft})
	if err != nil {
		t.Fatal(err)
	}
	old, err := s.CreateRecording(ctx, "ws", draft.ID, e.ID, "chat-0", "ana")
	if err != nil {
		t.Fatal(err)
	}
	rec, err := s.CreateNewCaseRecording(ctx, "ws", draft.ID, e.ID, "chat-1", "ana", evidence.RecordingMeta{
		What: "Quiero comprobar el modo oscuro", AccountLabel: "QA", AccountSecrets: []string{"QA_EMAIL", "QA_PASSWORD"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if s.IsRecordingChat(ctx, old.ChatID) {
		t.Error("a new-case recording must close the case's other open recordings")
	}
	if !s.IsRecordingChat(ctx, "chat-1") {
		t.Error("the new-case chat must count as a recording chat (the chat key routes need it)")
	}

	got, m, err := s.GetRecording(ctx, "ws", rec.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != evidence.RecordingOpen || m.Mode != evidence.RecordingModeNew || m.What != "Quiero comprobar el modo oscuro" ||
		m.AccountLabel != "QA" || len(m.AccountSecrets) != 2 || m.AccountSecrets[1] != "QA_PASSWORD" || m.ReplayBatchID != "" {
		t.Errorf("got %+v %+v", got, m)
	}
	if _, _, err := s.GetRecording(ctx, "other", rec.ID); apperr.KindOf(err) != apperr.KindNotFound {
		t.Errorf("another workspace read the recording: %v", err)
	}
	if old, om, err := s.GetRecording(ctx, "ws", old.ID); err != nil || om.Mode != evidence.RecordingModeRerecord ||
		om.AccountSecrets == nil || old.Status != evidence.RecordingClosed {
		t.Errorf("a recording from before migration 8 reads as rerecord with no secrets: %+v %+v %v", old, om, err)
	}

	if err := s.SetRecordingReplay(ctx, rec.ID, "b1", "Apariencia"); err != nil {
		t.Fatal(err)
	}
	if err := s.SetRecordingReplay(ctx, rec.ID, "b2", ""); err != nil {
		t.Fatal(err)
	}
	m, err = s.RecordingMetaFor(ctx, rec.ID)
	if err != nil || m.ReplayBatchID != "b2" || m.FeatureName != "Apariencia" {
		t.Errorf("an empty feature keeps the proposal, the batch moves: %+v %v", m, err)
	}

	other, _ := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "Other project", ProjectID: "p2", State: evidence.StateDraft})
	if _, err := s.CreateNewCaseRecording(ctx, "ws", other.ID, e.ID, "chat-2", "ana", evidence.RecordingMeta{What: "x"}); err != nil {
		t.Fatal(err)
	}
	bobs, _ := s.CreateCase(ctx, "ws", "bob", evidence.Case{Title: "Bob's", ProjectID: "p1", State: evidence.StateDraft})
	if _, err := s.CreateNewCaseRecording(ctx, "ws", bobs.ID, e.ID, "chat-3", "bob", evidence.RecordingMeta{What: "x"}); err != nil {
		t.Fatal(err)
	}
	recs, metas, err := s.ListOpenNewRecordings(ctx, "ws", "p1", "ana")
	if err != nil || len(recs) != 1 || recs[0].ID != rec.ID || len(metas) != 1 || metas[0].FeatureName != "Apariencia" {
		t.Errorf("open in p1 by ana = %+v %v", recs, err)
	}
	if recs, _, _ := s.ListOpenNewRecordings(ctx, "ws", "", "ana"); len(recs) != 2 {
		t.Errorf("every project = %d, want 2", len(recs))
	}

	if err := s.CloseRecording(ctx, rec.ID); err != nil {
		t.Fatal(err)
	}
	if recs, _, _ := s.ListOpenNewRecordings(ctx, "ws", "p1", "ana"); len(recs) != 0 {
		t.Errorf("a closed recording is still listed: %+v", recs)
	}
	if s.IsRecordingChat(ctx, "chat-1") {
		t.Error("a closed recording's chat still counts as recording")
	}
}

func TestDecisionLogKeepsTheWholeRequestOnlyForTheNewestCalls(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	e := mustEnv(t, s, "ws", "Staging")
	draft, err := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: "Buy", ProjectID: "p1", State: evidence.StateDraft})
	if err != nil {
		t.Fatal(err)
	}
	rec, err := s.CreateNewCaseRecording(ctx, "ws", draft.ID, e.ID, "chat-1", "ana", evidence.RecordingMeta{What: "buy"})
	if err != nil {
		t.Fatal(err)
	}
	const calls = 205
	for i := range calls {
		req := []byte(fmt.Sprintf(`{"state":{"n":%d},"questions":{}}`, i))
		if err := s.LogDecisionCall(ctx, evidence.DecisionRef{RecordingID: rec.ID}, 200, 0, []byte(`{}`), req, []byte(`{"answers":{}}`)); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.LogDecisionCall(ctx, evidence.DecisionRef{RecordingID: rec.ID}, 502, 0, []byte(`{}`), []byte(`{"state":{}}`), []byte(`<html>bad gateway`)); err != nil {
		t.Fatal(err)
	}
	log, err := s.DecisionLog(ctx, evidence.DecisionRef{RecordingID: rec.ID}, true)
	if err != nil || len(log) != calls+1 {
		t.Fatalf("log: %d %v", len(log), err)
	}
	kept := 0
	for _, c := range log {
		if c.Request != nil {
			kept++
		}
	}
	if kept != 200 || log[0].Request != nil || log[calls-1].Request == nil || log[calls].Answer != nil {
		t.Fatalf("kept %d whole; first %s, last %s %s", kept, log[0].Request, log[calls-1].Request, log[calls].Answer)
	}
}
