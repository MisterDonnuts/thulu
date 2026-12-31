package engineversion

import (
	"context"
	"errors"
	"log"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/engine"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/semver"
	"github.com/MisterDonnuts/thulu/internal/settings"
)

const settingsKey = "engines.versions"

const (
	checkEvery     = 12 * time.Hour
	checkTimeout   = 30 * time.Second
	recheckAfter   = 10 * time.Second
	installTimeout = 40 * time.Minute
)

type Store interface {
	GetJSON(ctx context.Context, key string, dest any) error
	PutJSON(ctx context.Context, key string, value any) error
}

type Installer interface {
	Install(ctx context.Context, engineName string, versions map[string]string, workspaceID string) error
}

type Lookup interface {
	Latest(ctx context.Context, pkg string) (string, error)
}

type Config struct {
	Store     Store
	Installer Installer
	Lookup    Lookup
	OnChange  func(versions map[string]string)
}

type Installing struct {
	Version string
	Since   time.Time
}

type Failure struct {
	Version string
	Err     error
	At      time.Time
}

type Status struct {
	Engine     string
	Package    string
	Pinned     string
	Chosen     string
	Latest     string
	Installing *Installing
	Failure    *Failure
}

func (s Status) Current() string {
	if s.Chosen != "" {
		return s.Chosen
	}
	return s.Pinned
}

func (s Status) UpdateAvailable() bool { return s.Latest != "" && semver.Newer(s.Latest, s.Current()) }

type Lookups struct {
	Off       bool
	LastCheck time.Time
	LastError error
}

type Manager struct {
	cfg Config

	checkMu sync.Mutex

	mu         sync.RWMutex
	chosen     map[string]string
	latest     map[string]string
	installing map[string]*Installing
	failures   map[string]*Failure
	lastCheck  time.Time
	lastErr    error
}

func New(ctx context.Context, cfg Config) *Manager {
	m := &Manager{
		cfg: cfg, chosen: map[string]string{}, latest: map[string]string{},
		installing: map[string]*Installing{}, failures: map[string]*Failure{},
	}
	var saved map[string]string
	err := cfg.Store.GetJSON(ctx, settingsKey, &saved)
	if !errors.Is(err, settings.ErrNotFound) {
		logx.Warn(err, "engineversion.log.load_failed")
	}
	for name, v := range saved {
		if _, ok := cliOf(name); ok && valid(v) {
			m.chosen[name] = v
		}
	}
	return m
}

func cliOf(name string) (engine.CLI, bool) {
	eng, err := engine.Get(name)
	if err != nil || name == "" {
		return engine.CLI{}, false
	}
	cli := eng.Capabilities().CLI
	return cli, cli.Package != ""
}

func valid(v string) bool {
	p, ok := semver.Parse(v)
	return ok && !p.Prerelease() && p.Build == "" && p.String() == v
}

func (m *Manager) CanInstall() bool { return m.cfg.Installer != nil }

func (m *Manager) Versions() map[string]string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.versionsLocked()
}

func (m *Manager) versionsLocked() map[string]string {
	out := map[string]string{}
	for name, v := range m.chosen {
		if cli, ok := cliOf(name); ok && semver.Newer(v, cli.Version) {
			out[name] = v
		}
	}
	return out
}

func (m *Manager) Env() map[string]string { return Env(m.Versions()) }

func Env(versions map[string]string) map[string]string {
	out := map[string]string{}
	for name, v := range versions {
		out[engine.VersionEnv(name)] = v
	}
	return out
}

func (m *Manager) Status() ([]Status, Lookups) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	versions := m.versionsLocked()
	names := engine.Known()
	slices.Sort(names)
	out := make([]Status, 0, len(names))
	for _, name := range names {
		cli, ok := cliOf(name)
		if !ok {
			continue
		}
		st := Status{Engine: name, Package: cli.Package, Pinned: cli.Version, Chosen: versions[name], Latest: m.latest[name]}
		if in := m.installing[name]; in != nil {
			c := *in
			st.Installing = &c
		}
		if f := m.failures[name]; f != nil {
			c := *f
			st.Failure = &c
		}
		out = append(out, st)
	}
	return out, Lookups{Off: m.cfg.Lookup == nil, LastCheck: m.lastCheck, LastError: m.lastErr}
}

func (m *Manager) Latest(name string) string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.latest[name]
}

func (m *Manager) Run(ctx context.Context) {
	if m.cfg.Lookup == nil {
		return
	}
	t := time.NewTicker(checkEvery)
	defer t.Stop()
	for {
		if err := m.Check(ctx); err != nil && ctx.Err() == nil {
			logx.Warn(err, "engineversion.log.check_failed")
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (m *Manager) Check(ctx context.Context) error {
	if m.cfg.Lookup == nil {
		return apperr.Conflict("engineversion.errors.lookups_off")
	}
	m.checkMu.Lock()
	defer m.checkMu.Unlock()
	m.mu.RLock()
	fresh := m.lastErr == nil && time.Since(m.lastCheck) < recheckAfter
	m.mu.RUnlock()
	if fresh {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, checkTimeout)
	defer cancel()
	found := map[string]string{}
	var failed error
	for _, name := range engine.Known() {
		cli, ok := cliOf(name)
		if !ok {
			continue
		}
		v, err := m.cfg.Lookup.Latest(ctx, cli.Package)
		if err == nil && !valid(v) {
			err = apperr.Invalid("engineversion.errors.bad_answer", "package", cli.Package)
		}
		if err != nil {
			failed = err
			continue
		}
		found[name] = v
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for name, v := range found {
		m.latest[name] = v
	}
	m.lastCheck, m.lastErr = time.Now().UTC(), failed
	return failed
}

func (m *Manager) Update(ctx context.Context, name, version, workspaceID string, done func(error)) error {
	cli, ok := cliOf(name)
	if !ok {
		return apperr.NotFound("engineversion.errors.unknown_engine", "engine", name)
	}
	if m.cfg.Installer == nil {
		return apperr.Precondition("engineversion.errors.no_agent_containers")
	}
	version = strings.TrimPrefix(strings.TrimSpace(version), "v")
	if !valid(version) {
		return apperr.Invalid("engineversion.errors.bad_version", "version", version)
	}
	if !semver.Newer(version, cli.Version) {
		return apperr.Invalid("engineversion.errors.not_newer", "version", version, "pinned", cli.Version)
	}
	m.mu.Lock()
	if in := m.installing[name]; in != nil {
		m.mu.Unlock()
		return apperr.Conflict("engineversion.errors.already_installing", "version", in.Version)
	}
	m.installing[name] = &Installing{Version: version, Since: time.Now().UTC()}
	delete(m.failures, name)
	versions := m.versionsLocked()
	m.mu.Unlock()
	versions[name] = version

	go func() {
		installCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), installTimeout)
		defer cancel()
		err := m.cfg.Installer.Install(installCtx, name, versions, workspaceID)
		if err == nil {
			err = m.choose(installCtx, name, version)
		}
		m.mu.Lock()
		delete(m.installing, name)
		if err != nil {
			m.failures[name] = &Failure{Version: version, Err: err, At: time.Now().UTC()}
		}
		m.mu.Unlock()
		if err != nil {
			logx.Warn(err, "engineversion.log.update_failed", "engine", name, "version", version)
		} else {
			log.Printf("[engines] %s", i18n.Log("engineversion.log.updated", "engine", name, "version", version))
		}
		done(err)
	}()
	return nil
}

func (m *Manager) Reset(ctx context.Context, name string) error {
	if _, ok := cliOf(name); !ok {
		return apperr.NotFound("engineversion.errors.unknown_engine", "engine", name)
	}
	m.mu.RLock()
	in := m.installing[name]
	m.mu.RUnlock()
	if in != nil {
		return apperr.Conflict("engineversion.errors.already_installing", "version", in.Version)
	}
	return m.choose(ctx, name, "")
}

func (m *Manager) choose(ctx context.Context, name, version string) error {
	versions, err := m.save(ctx, name, version)
	if err != nil {
		return err
	}
	if m.cfg.OnChange != nil {
		m.cfg.OnChange(versions)
	}
	return nil
}

func (m *Manager) save(ctx context.Context, name, version string) (map[string]string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	next := maps.Clone(m.chosen)
	delete(next, name)
	if version != "" {
		next[name] = version
	}
	if err := m.cfg.Store.PutJSON(ctx, settingsKey, next); err != nil {
		return nil, apperr.Wrap(err, "engineversion.errors.save")
	}
	m.chosen = next
	delete(m.failures, name)
	return m.versionsLocked(), nil
}
