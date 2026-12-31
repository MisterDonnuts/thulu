package api

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/chat"
	"github.com/MisterDonnuts/thulu/internal/secrets"
	"github.com/MisterDonnuts/thulu/internal/types"
)

func TestSwitchingTheExecutorHalfway(t *testing.T) {
	rig := newNewCaseRig(t)
	if w := putJSON(t, rig.h, "/settings/jev", map[string]any{"key": "ts-key-example-only"}, rig.ana); w.Code != http.StatusOK {
		t.Fatalf("set key: %d %s", w.Code, w.Body)
	}
	w := postJSONAuth(t, rig.h, "/evidence/recordings", rig.ana, map[string]any{"project_id": rig.pid, "environment_id": rig.env.ID, "what": "Buy pliers"})
	if w.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", w.Code, w.Body)
	}
	rec := decode[newCaseCreated](t, w).Recording
	path := "/evidence/recordings/" + rec.ID + "/executor"
	messages := func() int {
		waitFor(t, 5*time.Second, func() bool {
			return len(rig.srv.chatSvc.Queue(rec.ChatID)) == 0 && !rig.srv.chatSvc.Runtime().TurnInFlight(rec.ChatID)
		})
		msgs, err := rig.srv.chatSvc.Store().ListMessages(t.Context(), rec.ChatID, 20, "")
		if err != nil {
			t.Fatal(err)
		}
		n := 0
		for _, m := range msgs {
			if m.Role == chat.RoleUser && strings.Contains(m.Text, "makes the clicks") {
				n++
			}
		}
		return n
	}
	if w := putJSON(t, rig.h, path, map[string]any{"kind": "robot"}, rig.ana); w.Code != http.StatusBadRequest {
		t.Errorf("unknown executor: %d %s", w.Code, w.Body)
	}
	before := messages()
	if w := putJSON(t, rig.h, path, jevExecutor, rig.ana); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"clicks":"Jev"`) {
		t.Fatalf("to the decision model: %d %s", w.Code, w.Body)
	}
	if got := messages(); got != before+1 {
		t.Errorf("a tester that was clicking was told %d times", got-before)
	}
	if w := putJSON(t, rig.h, path, map[string]any{}, rig.ana); w.Code != http.StatusOK {
		t.Fatalf("to the tester: %d %s", w.Code, w.Body)
	}
	if got := messages(); got != before+1 {
		t.Errorf("going back to the tester posted a message")
	}
	if err := rig.store.CloseRecording(t.Context(), rec.ID); err != nil {
		t.Fatal(err)
	}
	if w := putJSON(t, rig.h, path, jevExecutor, rig.ana); w.Code != http.StatusConflict {
		t.Errorf("closed recording: %d %s", w.Code, w.Body)
	}
}

func TestHelperRunsForATesterThatMayTakeOver(t *testing.T) {
	f := newExecutorRig(t)
	at := f.tester(t, "t1", "claude-code")
	f.profile(t, secrets.LLMProfileInput{Name: "s", Engine: "claude-code", RawKey: "sk-ant-oat01-x", IsDefault: true})
	f.recording(t, "chat-jev", "t1", types.Executor{Kind: types.ExecutorDecision, Provider: types.DecisionProviderJev})
	env := map[string]string{"CHAT_ID": "chat-jev"}
	if f.srv.applyExecutor(t.Context(), env, f.ws, at); env[envExecutor] != "cli" || env[envExecutorOAuth] != "" {
		t.Fatalf("env = %v", env)
	}
}
