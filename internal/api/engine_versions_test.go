package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/engine/claudecode"
	"github.com/MisterDonnuts/thulu/internal/engineversion"
	"github.com/MisterDonnuts/thulu/internal/runner"
)

type engineInstall func(workspace string) error

func (f engineInstall) Install(_ context.Context, _ string, _ map[string]string, workspace string) error {
	return f(workspace)
}

type engineLatest string

func (v engineLatest) Latest(context.Context, string) (string, error) { return string(v), nil }

type engineVersionsFixture struct {
	srv         *Server
	h           http.Handler
	token, ws   string
	install     error
	installedIn chan string
}

func newEngineVersionsFixture(t *testing.T) *engineVersionsFixture {
	t.Helper()
	srv, h := newIntegrationServer(t)
	f := &engineVersionsFixture{srv: srv, h: h, installedIn: make(chan string, 4)}
	srv.SetEngineVersions(engineversion.New(t.Context(), engineversion.Config{
		Store: srv.settingsStore, Lookup: engineLatest("99.2.0"),
		Installer: engineInstall(func(workspace string) error {
			f.installedIn <- workspace
			return f.install
		}),
	}))
	f.token, f.ws = mintWorkspaceUserAs(t, srv, "ops@example.com", "Ops", auth.RoleOwner)
	return f
}

func (f *engineVersionsFixture) call(t *testing.T, method, path, token string, body any) (int, engineVersionsView, string) {
	t.Helper()
	b, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(method, path, bytes.NewReader(b))
	r.Header.Set("Content-Type", "application/json")
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	w := httptest.NewRecorder()
	f.h.ServeHTTP(w, r)
	var v engineVersionsView
	if w.Code < 300 {
		if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
			t.Fatal(err)
		}
	}
	return w.Code, v, w.Body.String()
}

func claudeView(t *testing.T, v engineVersionsView) engineVersionView {
	t.Helper()
	for i := range v.Engines {
		if v.Engines[i].Engine == claudecode.Name {
			return v.Engines[i]
		}
	}
	t.Fatalf("no Claude Code in %+v", v)
	return engineVersionView{}
}

func (f *engineVersionsFixture) settled(t *testing.T) engineVersionView {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		_, v, _ := f.call(t, http.MethodGet, "/engines/versions", f.token, nil)
		if c := claudeView(t, v); c.Installing == "" || time.Now().After(deadline) {
			return c
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestEngineVersionsUpdateAndReset(t *testing.T) {
	f := newEngineVersionsFixture(t)
	t.Setenv(OperatorWorkspaceEnv, f.ws)

	code, v, body := f.call(t, http.MethodPost, "/engines/versions/check", f.token, nil)
	if c := claudeView(t, v); code != http.StatusOK || !v.CanChange || c.Latest != "99.2.0" || !c.UpdateAvailable || c.Current != claudecode.Version {
		t.Fatalf("check = %d %s", code, body)
	}
	if code, _, _ := f.call(t, http.MethodPost, "/engines/versions/check", f.token, nil); code != http.StatusTooManyRequests {
		t.Errorf("a second check right away = %d", code)
	}

	const path = "/engines/claude-code/version"
	if code, _, body := f.call(t, http.MethodPut, path, f.token, map[string]string{"version": "1.0.0"}); code != http.StatusBadRequest {
		t.Errorf("an older version = %d %s", code, body)
	}
	f.install = errors.New("registry down")
	if code, _, body := f.call(t, http.MethodPut, path, f.token, map[string]string{"version": "99.2.0"}); code != http.StatusAccepted {
		t.Fatalf("update = %d %s", code, body)
	}
	if c := f.settled(t); c.Current != claudecode.Version || c.FailedVersion != "99.2.0" || c.Error == "" {
		t.Fatalf("after a failed install: %+v", c)
	}
	f.install = nil
	if code, _, body := f.call(t, http.MethodPut, path, f.token, map[string]string{"version": "99.2.0"}); code != http.StatusAccepted {
		t.Fatalf("retry = %d %s", code, body)
	}
	if c := f.settled(t); c.Current != "99.2.0" || c.Chosen != "99.2.0" || c.UpdateAvailable || c.Error != "" {
		t.Fatalf("after the install: %+v", c)
	}
	code, v, body = f.call(t, http.MethodDelete, path, f.token, nil)
	if c := claudeView(t, v); code != http.StatusOK || c.Current != claudecode.Version || c.Chosen != "" {
		t.Fatalf("reset = %d %s", code, body)
	}
}

func TestEngineVersionsBelongToTheOperator(t *testing.T) {
	f := newEngineVersionsFixture(t)
	other, _ := mintWorkspaceUserAs(t, f.srv, "admin@example.org", "Other", auth.RoleOwner)
	member, _ := mintWorkspaceUserAs(t, f.srv, "member@example.org", "Member", auth.RoleViewer)
	t.Setenv(OperatorWorkspaceEnv, f.ws)

	if code, v, body := f.call(t, http.MethodGet, "/engines/versions", other, nil); code != http.StatusOK || v.CanChange {
		t.Errorf("another workspace's admin reads = %d %s", code, body)
	}
	for _, c := range [][2]string{{http.MethodPut, "/engines/claude-code/version"}, {http.MethodDelete, "/engines/claude-code/version"},
		{http.MethodPost, "/engines/versions/check"}} {
		if code, _, body := f.call(t, c[0], c[1], other, map[string]string{"version": "99.2.0"}); code != http.StatusForbidden {
			t.Errorf("%s %s by another workspace = %d %s", c[0], c[1], code, body)
		}
	}
	if code, _, body := f.call(t, http.MethodGet, "/engines/versions", member, nil); code != http.StatusForbidden {
		t.Errorf("a member reads = %d %s", code, body)
	}
}

func (f *engineVersionsFixture) registerLaptop(t *testing.T) *runner.RegisterResponse {
	t.Helper()
	rs, err := runner.NewStore(f.srv.secretsStore.DB())
	if err != nil {
		t.Fatal(err)
	}
	f.srv.SetRunners(rs)
	tok, _, err := rs.CreateRegistration(t.Context(), f.ws, "laptop", "")
	if err != nil {
		t.Fatal(err)
	}
	reg, err := rs.Register(t.Context(), runner.RegisterRequest{Token: tok})
	if err != nil {
		t.Fatal(err)
	}
	return reg
}

func TestEngineVersionsFromTheLocalSession(t *testing.T) {
	f := newEngineVersionsFixture(t)
	reg := f.registerLaptop(t)
	inv := runner.Inventory{Engines: []runner.EngineState{{Engine: claudecode.Name, Installed: true, Version: "2.0.1 (Claude Code)"}}}
	if err := f.srv.runnerStore.SaveInventory(t.Context(), reg.RunnerID, inv); err != nil {
		t.Fatal(err)
	}

	const localSession = ""
	code, v, body := f.call(t, http.MethodGet, "/engines/versions", localSession, nil)
	if c := claudeView(t, v); code != http.StatusOK || len(c.Machines) != 1 || c.Machines[0].RunnerID != reg.RunnerID {
		t.Errorf("the local session reads = %d %s", code, body)
	}
	if code, _, body := f.call(t, http.MethodPut, "/engines/claude-code/version", localSession, map[string]string{"version": "99.2.0"}); code != http.StatusAccepted {
		t.Fatalf("update = %d %s", code, body)
	}
	if ws := <-f.installedIn; ws != f.ws {
		t.Errorf("installed for workspace %q, want %q", ws, f.ws)
	}
	f.settled(t)
}

func TestEngineVersionsOnMachines(t *testing.T) {
	f := newEngineVersionsFixture(t)
	reg := f.registerLaptop(t)
	if err := f.srv.engineVersions.manager.Check(t.Context()); err != nil {
		t.Fatal(err)
	}
	report := func(st runner.EngineState) (int, runner.InventoryResponse) {
		t.Helper()
		b, _ := json.Marshal(runner.Inventory{Engines: []runner.EngineState{st}})
		r := httptest.NewRequest(http.MethodPut, "/runner/v1/inventory", bytes.NewReader(b))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Authorization", "Bearer "+reg.Credential)
		r.Header.Set(runner.ProtocolHeader, strconv.Itoa(runner.ProtocolVersion))
		w := httptest.NewRecorder()
		f.h.ServeHTTP(w, r)
		var out runner.InventoryResponse
		if w.Code == http.StatusOK {
			if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
				t.Fatal(err)
			}
		}
		return w.Code, out
	}
	machine := func() engineMachineView {
		t.Helper()
		_, v, body := f.call(t, http.MethodGet, "/engines/versions", f.token, nil)
		c := claudeView(t, v)
		if len(c.Machines) != 1 {
			t.Fatalf("machines: %s", body)
		}
		return c.Machines[0]
	}
	path := "/runners/" + reg.RunnerID + "/engines/claude-code/update"

	st := runner.EngineState{Engine: claudecode.Name, Installed: true, Version: "2.0.1 (Claude Code)"}
	if code, _ := report(st); code != http.StatusNoContent {
		t.Fatalf("report = %d", code)
	}
	if code, _, body := f.call(t, http.MethodPost, path, f.token, nil); code != http.StatusConflict {
		t.Errorf("a runner that cannot update = %d %s", code, body)
	}
	st.CanUpdate = true
	report(st)
	if m := machine(); m.Version != "2.0.1" || !m.UpdateAvailable || !m.CanUpdate || m.Update != nil {
		t.Fatalf("machine = %+v", m)
	}
	r := httptest.NewRequest(http.MethodPost, path, nil)
	r.Header.Set("Authorization", "Bearer "+f.token)
	w := httptest.NewRecorder()
	f.h.ServeHTTP(w, r)
	if w.Code != http.StatusAccepted {
		t.Fatalf("update = %d %s", w.Code, w.Body.String())
	}
	if m := machine(); m.Update == nil || m.Update.State != runner.EngineUpdateRequested {
		t.Fatalf("machine = %+v", m)
	}
	code, out := report(st)
	if code != http.StatusOK || len(out.EngineUpdates) != 1 || out.EngineUpdates[0].Engine != claudecode.Name {
		t.Fatalf("report = %d %+v", code, out)
	}
	st.Version = "99.2.0 (Claude Code)"
	st.Update = &runner.EngineUpdateState{ID: out.EngineUpdates[0].ID, State: runner.EngineUpdateDone, Detail: strings.Repeat("x", 9000)}
	if code, _ := report(st); code != http.StatusNoContent {
		t.Errorf("after it finished = %d", code)
	}
	if m := machine(); m.UpdateAvailable || m.Update == nil || m.Update.State != runner.EngineUpdateDone || len(m.Update.Detail) > 2400 {
		t.Errorf("machine = %+v", m)
	}
}
