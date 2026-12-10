package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/chat"
	"github.com/MisterDonnuts/thulu/internal/task"
)

// delegatedOn turns delegation on for the rig's chat (its creator is the workspace owner) and
// returns the chat's key.
func (rig *delegationRig) delegatedOn(t *testing.T) string {
	t.Helper()
	if w := rig.delegate(t, rig.token, true); w.Code != http.StatusOK {
		t.Fatalf("delegate: %d %s", w.Code, w.Body.String())
	}
	return rig.delegatedKey(t)
}

// mustHold asserts a 202 and returns the pending action it stored.
func (rig *delegationRig) mustHold(t *testing.T, w *httptest.ResponseRecorder, what string) *chat.Action {
	t.Helper()
	if w.Code != http.StatusAccepted {
		t.Fatalf("%s = %d, want 202 awaiting confirmation: %s", what, w.Code, w.Body.String())
	}
	var held struct {
		Status   string `json:"status"`
		ActionID string `json:"action_id"`
	}
	json.NewDecoder(w.Body).Decode(&held)
	if held.Status != "awaiting_confirmation" {
		t.Fatalf("%s: status = %q", what, held.Status)
	}
	a, err := rig.srv.chatSvc.Store().GetAction(t.Context(), rig.chatID, held.ActionID)
	if err != nil {
		t.Fatalf("%s: action %s: %v", what, held.ActionID, err)
	}
	if a.Status != chat.ActionPending {
		t.Errorf("%s: action status = %s, want pending", what, a.Status)
	}
	return a
}

func (rig *delegationRig) confirm(t *testing.T, a *chat.Action) chat.Action {
	t.Helper()
	w := tokenDo(t, rig.h, http.MethodPost, fmt.Sprintf("/chats/%s/actions/%s/confirm", rig.chatID, a.ID), rig.token, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("confirm %q = %d: %s", a.Summary, w.Code, w.Body.String())
	}
	var got chat.Action
	json.NewDecoder(w.Body).Decode(&got)
	return got
}

func TestChatDelegation_AdminChatAdministersBoards(t *testing.T) {
	t.Parallel()
	rig := newDelegationRig(t)
	key := rig.delegatedOn(t)

	if w := keyDo(t, rig.h, http.MethodPost, "/boards", key, map[string]any{
		"id": "dlg", "label": "DLG", "stages": twoStageFlow("dlg"),
	}); w.Code != http.StatusCreated {
		t.Fatalf("delegated admin POST /boards = %d: %s", w.Code, w.Body.String())
	}
	if w := keyDo(t, rig.h, http.MethodPatch, "/boards/dlg", key, map[string]any{"label": "Delegated"}); w.Code != http.StatusOK {
		t.Errorf("delegated admin PATCH /boards/dlg = %d: %s", w.Code, w.Body.String())
	}
	if w := keyDo(t, rig.h, http.MethodPost, "/stages?board=dlg", key, map[string]any{
		"id": "dlg_mid", "label": "Middle", "color": "#333333",
	}); w.Code != http.StatusCreated {
		t.Errorf("delegated admin POST /stages = %d: %s", w.Code, w.Body.String())
	}

	stage := rig.mustHold(t, keyDo(t, rig.h, http.MethodDelete, "/stages/dlg_mid?board=dlg", key, nil), "DELETE /stages/dlg_mid")
	if !strings.Contains(stage.Summary, "Middle") || !strings.Contains(stage.Summary, "Delegated") {
		t.Errorf("column summary = %q, want the column and board labels", stage.Summary)
	}
	agent := rig.mustHold(t, keyDo(t, rig.h, http.MethodPost, "/types", key, map[string]any{"name": "planted"}), "POST /types")
	if !strings.Contains(agent.Summary, "planted") {
		t.Errorf("agent summary = %q", agent.Summary)
	}
	rig.mustHold(t, keyDo(t, rig.h, http.MethodPut, "/types/planted/settings", key, map[string]any{}), "PUT /types/{name}/settings")
	board := rig.mustHold(t, keyDo(t, rig.h, http.MethodDelete, "/boards/dlg", key, nil), "DELETE /boards/dlg")
	if !strings.Contains(board.Summary, "Delegated") {
		t.Errorf("board summary = %q, want the board label", board.Summary)
	}
	if _, ok := rig.srv.boardInfo("dlg"); !ok {
		t.Fatal("board deleted before anyone confirmed")
	}

	if w := keyDo(t, rig.h, http.MethodDelete, "/boards/nope", key, nil); w.Code != http.StatusNotFound {
		t.Errorf("held delete of an unknown board = %d, want 404 before holding: %s", w.Code, w.Body.String())
	}

	got := rig.confirm(t, board)
	if got.Status != chat.ActionConfirmed || got.ResultCode >= 400 {
		t.Fatalf("confirmed board delete = %+v", got)
	}
	if _, ok := rig.srv.boardInfo("dlg"); ok {
		t.Error("board still there after the person confirmed")
	}
}

func TestChatDelegation_DeveloperChatStaysDeveloper(t *testing.T) {
	t.Parallel()
	rig := newDelegationRig(t)
	c := &chat.Chat{WorkspaceID: rig.ws, AgentType: "admin", Title: "Dev's", CreatedBy: "dev@test.com"}
	if err := rig.srv.chatSvc.Store().CreateChat(t.Context(), c); err != nil {
		t.Fatal(err)
	}
	if w := tokenDo(t, rig.h, http.MethodPost, "/chats/"+c.ID+"/delegation", rig.devToken, map[string]bool{"enabled": true}); w.Code != http.StatusOK {
		t.Fatalf("dev delegating own chat = %d: %s", w.Code, w.Body.String())
	}
	key := rig.runKey(t, auth.RunScope{ChatID: c.ID, Agent: "admin", Stage: "chat", DelegatedBy: "dev@test.com"})

	board := rig.srv.callerDefaultBoard(httptest.NewRequest(http.MethodGet, "/", nil))
	if row, err := rig.srv.taskStore.GetRow(t.Context(), rig.a); err == nil {
		board = row.BoardID
	}
	// Refused at once, not held: the developer could not confirm them either.
	for _, call := range []scopedCall{
		{http.MethodPost, "/boards", map[string]any{"id": "devb", "label": "x", "stages": twoStageFlow("devb")}},
		{http.MethodDelete, "/boards/" + board, nil},
		{http.MethodPost, "/types", map[string]any{"name": "planted"}},
	} {
		if w := keyDo(t, rig.h, call.method, call.path, key, call.body); w.Code != http.StatusForbidden {
			t.Errorf("developer's delegated key %s %s = %d, want 403: %s", call.method, call.path, w.Code, w.Body.String())
		}
	}
	if acts, _ := rig.srv.chatSvc.Store().ListActions(t.Context(), c.ID, chat.ActionPending); len(acts) != 0 {
		t.Errorf("pending actions = %+v, want none", acts)
	}
}

func TestChatDelegation_PersonDecisionsWaitForThePerson(t *testing.T) {
	t.Parallel()
	rig := newDelegationRig(t)
	withSkipDispatcher(rig.runScopeRig)
	key := rig.delegatedOn(t)

	w := postJSONAuth(t, rig.h, "/tasks/"+rig.a+"/approvals", rig.token, map[string]any{"label": "Push y PR aprobados"})
	if w.Code != http.StatusCreated {
		t.Fatalf("person asks for an approval = %d: %s", w.Code, w.Body.String())
	}
	var appr task.Approval
	json.NewDecoder(w.Body).Decode(&appr)
	base := "/tasks/" + rig.a + "/approvals/" + appr.ID

	decide := rig.mustHold(t, keyDo(t, rig.h, http.MethodPost, base+"/decide", key, map[string]string{"decision": "approved"}), "decide")
	if !strings.Contains(decide.Summary, "Push y PR aprobados") || !strings.Contains(decide.Summary, "«A»") {
		t.Errorf("decide summary = %q, want the approval and the task", decide.Summary)
	}
	if w := keyDo(t, rig.h, http.MethodPost, base+"/decide", key, map[string]string{"decision": "maybe"}); w.Code != http.StatusBadRequest {
		t.Errorf("held decide with a bad decision = %d, want 400 before holding", w.Code)
	}
	rig.mustHold(t, keyDo(t, rig.h, http.MethodDelete, base, key, nil), "DELETE approval")
	rig.mustHold(t, keyDo(t, rig.h, http.MethodPatch, "/tasks/"+rig.a+"/flags/"+appr.ID, key, map[string]any{"status": "approved"}), "PATCH flag")
	merge := rig.mustHold(t, keyDo(t, rig.h, http.MethodPost, "/tasks/"+rig.a+"/merge", key, nil), "merge")
	if !strings.Contains(merge.Summary, "«A»") {
		t.Errorf("merge summary = %q", merge.Summary)
	}

	// Any other run still gets the 403.
	for _, call := range []scopedCall{
		{http.MethodPost, base + "/decide", map[string]string{"decision": "approved"}},
		{http.MethodDelete, base, nil},
		{http.MethodPatch, "/tasks/" + rig.a + "/flags/" + appr.ID, map[string]any{"status": "approved"}},
		{http.MethodPost, "/tasks/" + rig.a + "/merge", nil},
	} {
		if w := keyDo(t, rig.h, call.method, call.path, rig.keyA, call.body); w.Code != http.StatusForbidden {
			t.Errorf("task run %s %s = %d, want 403: %s", call.method, call.path, w.Code, w.Body.String())
		}
	}
	if got, _ := rig.srv.taskStore.GetApproval(t.Context(), appr.ID); got == nil || got.Status != task.ApprovalPending {
		t.Errorf("approval decided before anyone confirmed: %+v", got)
	}
}

func TestChatDelegation_ConfirmRunsAsThePerson(t *testing.T) {
	t.Parallel()
	rig := newDelegationRig(t)
	withSkipDispatcher(rig.runScopeRig)
	key := rig.delegatedOn(t)

	if w := putJSON(t, rig.h, "/tasks/"+rig.b+"/criteria", map[string]any{"criteria": []map[string]string{{"key": "AC-1", "text": "logs in"}}}, rig.token); w.Code != http.StatusOK {
		t.Fatalf("set criteria = %d: %s", w.Code, w.Body.String())
	}
	addCases(t, rig.h, rig.token, rig.b, map[string]any{"title": "Pays with a real card"})

	if w := keyDo(t, rig.h, http.MethodPost, "/tasks/"+rig.b+"/test-cases/waive", key, map[string]any{"cases": []string{}, "reason": "x"}); w.Code != http.StatusBadRequest {
		t.Errorf("held waiver of no case = %d, want 400 before holding", w.Code)
	}
	approve := rig.mustHold(t, keyDo(t, rig.h, http.MethodPost, "/tasks/"+rig.b+"/criteria/approve", key, nil), "criteria approve")
	waive := rig.mustHold(t, keyDo(t, rig.h, http.MethodPost, "/tasks/"+rig.b+"/test-cases/waive", key,
		map[string]any{"cases": []string{"TC-1"}, "reason": "No real card in staging"}), "waive")
	if !strings.Contains(waive.Summary, "TC-1") || !strings.Contains(waive.Summary, "No real card in staging") {
		t.Errorf("waive summary = %q", waive.Summary)
	}

	if got := rig.confirm(t, approve); got.Status != chat.ActionConfirmed || got.ResultCode != http.StatusOK {
		t.Fatalf("confirmed criteria approval = %+v", got)
	}
	crit, err := rig.srv.taskStore.ListCriteria(t.Context(), rig.b)
	if err != nil || len(crit) != 1 || crit[0].ApprovedBy != rig.ownerEmail {
		t.Errorf("criteria after confirm = %+v (%v), want approved by %s", crit, err, rig.ownerEmail)
	}
	if got := rig.confirm(t, waive); got.Status != chat.ActionConfirmed || got.ResultCode != http.StatusOK {
		t.Fatalf("confirmed waiver = %+v", got)
	}
	cases := listCases(t, rig.h, rig.token, rig.b)
	if len(cases) != 1 || cases[0].Status != task.TestCaseWaived || len(cases[0].Runs) != 1 || cases[0].Runs[0].Author != rig.ownerEmail {
		t.Errorf("case after confirm = %+v, want waived in %s's name", cases, rig.ownerEmail)
	}
}

func TestChatDelegation_ReadsAnyTasksSession(t *testing.T) {
	t.Parallel()
	rig := newDelegationRig(t)
	key := rig.delegatedOn(t)

	for _, path := range []string{
		"/tasks/" + rig.b1 + "/conversation-transcript?agent=developer",
		"/tasks/" + rig.b1 + "/session-snapshot?agent=developer&sid=s1",
	} {
		if w := keyDo(t, rig.h, http.MethodGet, path, key, nil); w.Code != http.StatusNotFound {
			t.Errorf("delegated GET %s = %d, want 404 (read allowed, nothing saved): %s", path, w.Code, w.Body.String())
		}
	}
	if w := keyDo(t, rig.h, http.MethodPut, "/tasks/"+rig.b1+"/session-snapshot?sid=s1", key, nil); w.Code != http.StatusForbidden {
		t.Errorf("delegated PUT session-snapshot = %d, want 403", w.Code)
	}

	plain := rig.runKey(t, auth.RunScope{ChatID: rig.chatID, Agent: "admin", Stage: "chat"})
	if w := keyDo(t, rig.h, http.MethodGet, "/tasks/"+rig.b1+"/conversation-transcript?agent=developer", plain, nil); w.Code != http.StatusForbidden {
		t.Errorf("undelegated chat reading a transcript = %d, want 403", w.Code)
	}
	otherToken, _ := mintWorkspaceUser(t, rig.srv, "other-sess@test.com", "Other")
	other := taskIDFor(t, rig.h, otherToken, "Other's task")
	if w := keyDo(t, rig.h, http.MethodGet, "/tasks/"+other+"/conversation-transcript?agent=developer", key, nil); w.Code != http.StatusForbidden {
		t.Errorf("delegated chat reading another workspace's transcript = %d, want 403", w.Code)
	}
}

func TestChatDelegation_AddsSkips(t *testing.T) {
	t.Parallel()
	rig := newDelegationRig(t)
	withSkipDispatcher(rig.runScopeRig)
	key := rig.delegatedOn(t)

	if w := keyDo(t, rig.h, http.MethodPost, "/tasks/"+rig.b+"/stage-skips", key, skipBody("testing", "a backend fix with no screen")); w.Code != http.StatusOK {
		t.Fatalf("delegated chat adding a skip = %d: %s", w.Code, w.Body.String())
	}
	if got := skipsOf(t, rig.runScopeRig, rig.b); len(got) != 1 || got[0].Stage != "testing" {
		t.Errorf("skips = %+v", got)
	}
	plain := rig.runKey(t, auth.RunScope{ChatID: rig.chatID, Agent: "admin", Stage: "chat"})
	if w := keyDo(t, rig.h, http.MethodPost, "/tasks/"+rig.b+"/stage-skips", plain, skipBody("testing", "x")); w.Code != http.StatusForbidden {
		t.Errorf("undelegated chat adding a skip = %d, want 403", w.Code)
	}
}

func TestChatDelegation_BoardTypesHeldOnlyWhenTasksMove(t *testing.T) {
	t.Parallel()
	rig := newDelegationRig(t)
	key := rig.delegatedOn(t)
	row, err := rig.srv.taskStore.GetRow(t.Context(), rig.a)
	if err != nil {
		t.Fatal(err)
	}
	path := "/boards/" + row.BoardID + "/types"
	both := map[string]any{"types": []map[string]any{
		{"id": "bugfix", "label": "Bugfix"}, {"id": "feature", "label": "Feature"},
	}}
	if w := putJSON(t, rig.h, path, both, rig.token); w.Code != http.StatusOK {
		t.Fatalf("person sets types = %d: %s", w.Code, w.Body.String())
	}
	if w := postJSONAuth(t, rig.h, "/tasks", rig.token, map[string]any{"title": "typed", "type_id": "bugfix"}); w.Code != http.StatusCreated {
		t.Fatalf("typed task = %d: %s", w.Code, w.Body.String())
	}

	if w := keyDo(t, rig.h, http.MethodPut, path, key, both); w.Code != http.StatusOK {
		t.Errorf("delegated PUT that moves nothing = %d, want 200: %s", w.Code, w.Body.String())
	}
	onlyFeature := map[string]any{"types": []map[string]any{{"id": "feature", "label": "Feature"}}}
	if w := keyDo(t, rig.h, http.MethodPut, path, key, onlyFeature); w.Code != http.StatusConflict {
		t.Errorf("delegated PUT dropping a type with tasks, no move_to = %d, want the handler's 409: %s", w.Code, w.Body.String())
	}
	a := rig.mustHold(t, keyDo(t, rig.h, http.MethodPut, path+"?move_to=feature", key, onlyFeature), "PUT types moving a task")
	if !strings.Contains(a.Summary, "1 task") {
		t.Errorf("summary = %q, want the count of moved tasks", a.Summary)
	}
	if got := rig.confirm(t, a); got.Status != chat.ActionConfirmed || got.ResultCode != http.StatusOK {
		t.Errorf("confirmed type change = %+v", got)
	}
}
