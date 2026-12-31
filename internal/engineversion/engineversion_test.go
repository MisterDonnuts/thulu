package engineversion

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/engine/claudecode"
	"github.com/MisterDonnuts/thulu/internal/engine/codex"
	"github.com/MisterDonnuts/thulu/internal/settings"
)

type memStore map[string]string

func (m memStore) GetJSON(_ context.Context, key string, dest any) error {
	raw, ok := m[key]
	if !ok {
		return settings.ErrNotFound
	}
	return json.Unmarshal([]byte(raw), dest)
}

func (m memStore) PutJSON(_ context.Context, key string, v any) error {
	b, err := json.Marshal(v)
	m[key] = string(b)
	return err
}

type installerFunc func(name string, versions map[string]string, ws string) error

func (f installerFunc) Install(_ context.Context, name string, versions map[string]string, ws string) error {
	return f(name, versions, ws)
}

type lookupFunc func(pkg string) (string, error)

func (f lookupFunc) Latest(_ context.Context, pkg string) (string, error) { return f(pkg) }

func update(t *testing.T, m *Manager, name, version string) error {
	t.Helper()
	done := make(chan error, 1)
	if err := m.Update(t.Context(), name, version, "ws1", func(err error) { done <- err }); err != nil {
		t.Fatal(err)
	}
	return <-done
}

func statusOf(t *testing.T, m *Manager, name string) Status {
	t.Helper()
	list, _ := m.Status()
	for _, st := range list {
		if st.Engine == name {
			return st
		}
	}
	t.Fatalf("no status for %s", name)
	return Status{}
}

func TestUpdateIsUsedOnlyAfterItInstalls(t *testing.T) {
	store := memStore{}
	fail := errors.New("no network")
	var asked map[string]string
	var changes []map[string]string
	m := New(t.Context(), Config{Store: store, OnChange: func(v map[string]string) { changes = append(changes, v) },
		Installer: installerFunc(func(_ string, versions map[string]string, ws string) error {
			asked = versions
			if ws != "ws1" {
				t.Errorf("workspace = %q", ws)
			}
			return fail
		})})

	if err := update(t, m, claudecode.Name, "99.1.0"); !errors.Is(err, fail) {
		t.Fatalf("err = %v", err)
	}
	st := statusOf(t, m, claudecode.Name)
	if st.Current() != claudecode.Version || st.Failure == nil || st.Failure.Version != "99.1.0" || len(m.Env()) != 0 || len(changes) != 0 {
		t.Fatalf("a failed install changed the version in use: %+v, env %v", st, m.Env())
	}

	fail = nil
	if err := update(t, m, claudecode.Name, "v99.1.0"); err != nil {
		t.Fatal(err)
	}
	if st = statusOf(t, m, claudecode.Name); st.Current() != "99.1.0" || st.Failure != nil {
		t.Fatalf("status = %+v", st)
	}
	if err := update(t, m, codex.Name, "98.0.0"); err != nil {
		t.Fatal(err)
	}
	if want := map[string]string{claudecode.Name: "99.1.0", codex.Name: "98.0.0"}; !maps.Equal(asked, want) || !maps.Equal(changes[len(changes)-1], want) {
		t.Fatalf("installer got %v, OnChange %v", asked, changes)
	}

	again := New(t.Context(), Config{Store: store})
	if want := map[string]string{"OCTOPUS_ENGINE_VERSION_CLAUDE_CODE": "99.1.0", "OCTOPUS_ENGINE_VERSION_CODEX": "98.0.0"}; !maps.Equal(again.Env(), want) {
		t.Fatalf("after a restart env = %v", again.Env())
	}
	if err := again.Reset(t.Context(), claudecode.Name); err != nil {
		t.Fatal(err)
	}
	if v := again.Versions(); len(v) != 1 || v[codex.Name] == "" {
		t.Fatalf("after the reset versions = %v", v)
	}
}

func TestANewerPinWinsOverAnOlderChoice(t *testing.T) {
	m := New(t.Context(), Config{Store: memStore{settingsKey: `{"claude-code":"1.0.0","codex":"1.0.0; id","gone":"9.0.0"}`}})
	if len(m.Env()) != 0 {
		t.Fatalf("env = %v", m.Env())
	}
}

func TestUpdateRefusals(t *testing.T) {
	block := make(chan struct{})
	m := New(t.Context(), Config{Store: memStore{}, Installer: installerFunc(func(string, map[string]string, string) error {
		<-block
		return nil
	})})
	for version, key := range map[string]string{
		"latest": "engineversion.errors.bad_version", "99.0.0-beta.1": "engineversion.errors.bad_version",
		"99.0": "engineversion.errors.bad_version", "99.0.0;id": "engineversion.errors.bad_version",
		"1.0.0": "engineversion.errors.not_newer", claudecode.Version: "engineversion.errors.not_newer",
	} {
		if err := m.Update(t.Context(), claudecode.Name, version, "", func(error) {}); apperr.Code(err) != key {
			t.Errorf("%s: err = %v, want %s", version, err, key)
		}
	}
	if err := m.Update(t.Context(), "nope", "99.0.0", "", func(error) {}); apperr.Code(err) != "engineversion.errors.unknown_engine" {
		t.Errorf("unknown engine: %v", err)
	}

	done := make(chan error, 1)
	if err := m.Update(t.Context(), claudecode.Name, "99.0.0", "", func(err error) { done <- err }); err != nil {
		t.Fatal(err)
	}
	if err := m.Update(t.Context(), claudecode.Name, "99.0.1", "", func(error) {}); apperr.Code(err) != "engineversion.errors.already_installing" {
		t.Errorf("second update: %v", err)
	}
	if err := m.Reset(t.Context(), claudecode.Name); apperr.Code(err) != "engineversion.errors.already_installing" {
		t.Errorf("reset during an install: %v", err)
	}
	close(block)
	<-done

	none := New(t.Context(), Config{Store: memStore{}})
	if err := none.Update(t.Context(), claudecode.Name, "99.0.0", "", func(error) {}); apperr.Code(err) != "engineversion.errors.no_agent_containers" {
		t.Errorf("without containers: %v", err)
	}
}

func TestCheckKeepsWhatItKnowsWhenOneLookupFails(t *testing.T) {
	answers := map[string]string{claudecode.Package: "99.0.0", codex.Package: "98.0.0"}
	m := New(t.Context(), Config{Store: memStore{}, Lookup: lookupFunc(func(pkg string) (string, error) {
		if v := answers[pkg]; v != "" {
			return v, nil
		}
		return "", errors.New("down")
	})})
	if err := m.Check(t.Context()); err != nil {
		t.Fatal(err)
	}
	if st := statusOf(t, m, claudecode.Name); st.Latest != "99.0.0" || !st.UpdateAvailable() {
		t.Fatalf("status = %+v", st)
	}
	delete(answers, claudecode.Package)
	answers[codex.Package] = "98.1.0-alpha.1"
	m.lastCheck = m.lastCheck.Add(-recheckAfter)
	if err := m.Check(t.Context()); err == nil {
		t.Fatal("the failed lookup was not reported")
	}
	if c, x := statusOf(t, m, claudecode.Name), statusOf(t, m, codex.Name); c.Latest != "99.0.0" || x.Latest != "98.0.0" {
		t.Errorf("latest = %q, %q", c.Latest, x.Latest)
	}
	if _, l := m.Status(); l.LastError == nil || l.Off {
		t.Errorf("lookups = %+v", l)
	}
}

func TestNPMLookup(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/npm/@openai/codex/latest" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{"name":"@openai/codex","version":"1.2.3"}`))
	}))
	defer srv.Close()
	env := map[string]string{EnvRegistry: srv.URL + "/npm/", "OCTOPUS_UPDATE_SOURCE": "off"}
	get := func(k string) string { return env[k] }
	l := LookupFromEnv(get)
	if v, err := l.Latest(t.Context(), codex.Package); err != nil || v != "1.2.3" {
		t.Fatalf("Latest = %q, %v", v, err)
	}
	if _, err := l.Latest(t.Context(), "missing"); apperr.Code(err) != "engineversion.errors.registry_status" {
		t.Errorf("missing package: %v", err)
	}

	env[EnvRegistry] = "http://ada:s3cret@127.0.0.1:1"
	if _, err := LookupFromEnv(get).Latest(t.Context(), codex.Package); err == nil || strings.Contains(err.Error(), "s3cret") {
		t.Errorf("err = %v, want one without the registry's credentials", err)
	}
	env[EnvRegistry] = ""
	if LookupFromEnv(get) != nil {
		t.Error("lookups must be off with OCTOPUS_UPDATE_SOURCE=off and no registry")
	}
}
