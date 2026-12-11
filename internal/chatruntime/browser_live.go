package chatruntime

import (
	"context"
	"errors"
	"net/http"
	"net/url"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

// The raw run key in Header never leaves the daemon except toward thulu-browser.
type LiveTarget struct {
	URL     string
	Header  http.Header
	ViaExec bool
}

var (
	ErrLiveNotRunning = apperr.Conflict("chatruntime.errors.live_not_running")
	ErrLiveKeyLost    = apperr.Conflict("chatruntime.errors.live_key_lost")
)

const liveUnsupportedKey = "chatruntime.errors.live_unsupported"

const (
	LiveNoSharedBrowser = "no_shared_browser"
	LivePerRunDocker    = "per_run_docker"
)

func errLiveUnsupported(reason string) error {
	return apperr.Conflict(liveUnsupportedKey, "reason", reason)
}

func LiveCode(err error) string {
	switch {
	case errors.Is(err, ErrLiveNotRunning):
		return "not_running"
	case errors.Is(err, ErrLiveKeyLost):
		return "key_lost"
	}
	var e *apperr.Error
	if errors.As(err, &e) && e.Key == liveUnsupportedKey {
		for i := 0; i+1 < len(e.Args); i += 2 {
			if e.Args[i] == "reason" {
				if s, ok := e.Args[i+1].(string); ok {
					return s
				}
			}
		}
	}
	return ""
}

type liveBackend interface {
	BrowserLive(ctx context.Context, podName string) (LiveTarget, error)
}

func (m *Manager) BrowserLive(ctx context.Context, chatID string) (LiveTarget, error) {
	rt, err := m.store.Get(chatID)
	if err != nil || rt == nil || rt.Status != StatusReady || rt.ContainerID == "" {
		return LiveTarget{}, ErrLiveNotRunning
	}
	m.keyMu.Lock()
	raw := m.rawByChat[chatID]
	m.keyMu.Unlock()
	if raw == "" {
		return LiveTarget{}, ErrLiveKeyLost
	}
	header := http.Header{}
	header.Set("X-API-Key", raw)
	switch {
	case machineOf(rt.ContainerID) != "":
		return m.sharedLive(header)
	case m.noPerRunBrowser:
		return LiveTarget{}, errLiveUnsupported(LivePerRunDocker)
	case !m.browser.PerRun():
		return m.sharedLive(header)
	}
	lb, ok := m.backend.(liveBackend)
	if !ok {
		return LiveTarget{}, errLiveUnsupported(LivePerRunDocker)
	}
	target, err := lb.BrowserLive(ctx, rt.ContainerID)
	if err != nil {
		return LiveTarget{}, err
	}
	if target.Header == nil {
		target.Header = http.Header{}
	}
	target.Header.Set("X-API-Key", raw)
	return target, nil
}

func (m *Manager) sharedLive(header http.Header) (LiveTarget, error) {
	if m.mcpFwd == nil {
		return LiveTarget{}, errLiveUnsupported(LiveNoSharedBrowser)
	}
	up, ok := m.mcpFwd.Lookup("thulu-browser")
	if !ok || up.URL == "" {
		return LiveTarget{}, errLiveUnsupported(LiveNoSharedBrowser)
	}
	u, err := url.Parse(up.URL)
	if err != nil || u.Host == "" {
		return LiveTarget{}, errLiveUnsupported(LiveNoSharedBrowser)
	}
	u.Path = "/live"
	u.RawPath = ""
	u.RawQuery = ""
	u.Fragment = ""
	return LiveTarget{URL: u.String(), Header: header}, nil
}

func (m *Manager) rememberRawKey(chatID, raw string) {
	m.keyMu.Lock()
	defer m.keyMu.Unlock()
	if m.rawByChat == nil {
		m.rawByChat = map[string]string{}
	}
	m.rawByChat[chatID] = raw
}

// Callers hold keyMu.
func (m *Manager) forgetRawKeyLocked(chatID string) {
	delete(m.rawByChat, chatID)
}

func (s *Service) BrowserLive(ctx context.Context, chatID string) (LiveTarget, error) {
	if s.rt == nil {
		return LiveTarget{}, ErrLiveNotRunning
	}
	return s.rt.BrowserLive(ctx, chatID)
}
