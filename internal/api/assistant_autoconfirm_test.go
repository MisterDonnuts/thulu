package api

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/chat"
)

func TestAssistant_AutoConfirm(t *testing.T) {
	t.Parallel()
	rig := newAssistantRig(t)
	if rig.cfg.AutoConfirm {
		t.Fatal("automatic confirmation starts off")
	}
	inbox, err := rig.srv.assistantInbox(t.Context(), &rig.cfg)
	if err != nil {
		t.Fatal(err)
	}

	if w := keyDo(t, rig.h, http.MethodDelete, "/tasks/"+rig.b1, rig.key, nil); w.Code != http.StatusAccepted {
		t.Fatalf("off: the assistant deleting a task = %d, want 202: %s", w.Code, w.Body.String())
	}
	if w := getJSON(t, rig.h, "/tasks/"+rig.b1, rig.token); w.Code != http.StatusOK {
		t.Fatalf("off: the task is still there until its person confirms, got %d", w.Code)
	}

	other, err := rig.srv.authStore.CreateUser(t.Context(), "other-admin@test.com", "Other")
	if err != nil {
		t.Fatal(err)
	}
	if err = rig.srv.authStore.AddMember(t.Context(), rig.ws, other.ID, auth.RoleAdmin); err != nil {
		t.Fatal(err)
	}
	otherToken, err := auth.IssueJWT(auth.Claims{UserID: other.ID, Email: other.Email, WorkspaceID: rig.ws, Role: auth.RoleAdmin})
	if err != nil {
		t.Fatal(err)
	}
	if w := tokenDo(t, rig.h, http.MethodPut, "/assistant", otherToken, map[string]any{"auto_confirm": true}); w.Code != http.StatusForbidden {
		t.Fatalf("another admin turning it on = %d, want 403: %s", w.Code, w.Body.String())
	}
	var view assistantView
	json.NewDecoder(getJSON(t, rig.h, "/assistant", otherToken).Body).Decode(&view)
	if view.Recipient == nil || view.Recipient.You {
		t.Fatalf("another admin is not the recipient: %+v", view.Recipient)
	}

	w := tokenDo(t, rig.h, http.MethodPut, "/assistant", rig.token, map[string]any{"auto_confirm": true})
	var cfg struct {
		AutoConfirm bool `json:"auto_confirm"`
	}
	json.NewDecoder(w.Body).Decode(&cfg)
	if w.Code != http.StatusOK || !cfg.AutoConfirm {
		t.Fatalf("the recipient turning it on = %d %+v", w.Code, cfg)
	}
	json.NewDecoder(getJSON(t, rig.h, "/assistant", rig.token).Body).Decode(&view)
	if view.Recipient == nil || !view.Recipient.You {
		t.Fatalf("the recipient reads themselves as such: %+v", view.Recipient)
	}
	if w := tokenDo(t, rig.h, http.MethodPut, "/assistant", otherToken, map[string]any{"auto_confirm": true, "msgs_per_hour": 3}); w.Code != http.StatusOK {
		t.Fatalf("another admin saving with it already on = %d: %s", w.Code, w.Body.String())
	}

	key := rig.runKey(t, auth.RunScope{ChatID: rig.logChat.ID, Agent: "helper", Stage: "chat",
		DelegatedBy: rig.ownerEmail, Assistant: true})
	if w := keyDo(t, rig.h, http.MethodDelete, "/tasks/"+rig.a2, key, nil); w.Code >= 300 {
		t.Fatalf("on: the assistant deleting a task = %d, want the route's own answer: %s", w.Code, w.Body.String())
	}
	if w := getJSON(t, rig.h, "/tasks/"+rig.a2, rig.token); w.Code != http.StatusNotFound {
		t.Fatalf("on: the task is gone, got %d", w.Code)
	}
	acts, err := rig.srv.chatSvc.Store().ListActions(t.Context(), inbox.ID, chat.ActionConfirmed)
	if err != nil {
		t.Fatal(err)
	}
	if len(acts) != 1 || acts[0].DecidedBy != chat.DecidedAuto || acts[0].ResultCode >= 300 {
		t.Fatalf("on: the chat records one action confirmed automatically, got %+v", acts)
	}

	dev, err := rig.srv.authStore.GetUserByEmail(t.Context(), "dev@test.com")
	if err != nil || dev == nil {
		t.Fatalf("dev user: %v", err)
	}
	w = tokenDo(t, rig.h, http.MethodPut, "/assistant", rig.token, map[string]any{"recipient_user_id": dev.ID})
	json.NewDecoder(w.Body).Decode(&cfg)
	if w.Code != http.StatusOK || cfg.AutoConfirm {
		t.Fatalf("a new recipient starts with it off: %d %+v", w.Code, cfg)
	}
}
