package chatruntime

import (
	"context"
	"errors"
	"net/http"
	"net/url"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

// LiveTarget is where the daemon reads a chat's live browser view from (thulu-browser's GET /live,
// directly or through the chat pod's exec agent) and the headers that open it. The raw run key in
// Header never leaves the daemon except toward thulu-browser.
type LiveTarget struct {
	URL    string
	Header http.Header
	// ViaExec: the stream goes through the chat pod's exec agent, whose 404 and 405 mean an image
	// built before the live view (or a pod without a browser) rather than an old thulu-browser.
	ViaExec bool
}

// Why a chat has no live view. The API turns each into an `unavailable` event with LiveCode's code.
var (
	ErrLiveNotRunning = apperr.Conflict("chatruntime.errors.live_not_running")
	ErrLiveKeyLost    = apperr.Conflict("chatruntime.errors.live_key_lost")
)

const liveUnsupportedKey = "chatruntime.errors.live_unsupported"

// Reasons for ErrLiveUnsupported.
const (
	LiveNoSharedBrowser = "no_shared_browser"
	LivePerRunDocker    = "per_run_docker"
)

func errLiveUnsupported(reason string) error {
	return apperr.Conflict(liveUnsupportedKey, "reason", reason)
}

// LiveCode names a BrowserLive failure for the dashboard: not_running, key_lost, no_shared_browser,
// per_run_docker, or "" for any other error.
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

// liveBackend is implemented by backends whose chats get their own browser (the Kubernetes pod's
// sidecar); podName is the runtime's container id.
type liveBackend interface {
	BrowserLive(ctx context.Context, podName string) (LiveTarget, error)
}

// BrowserLive resolves where the chat's agent browser streams from. A chat on a runner machine, or
// any chat when the browser is shared, reads the shared thulu-browser with the chat's key; a per-run
// browser is reached through the chat pod.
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
		// Docker with per-run browsers: chat containers get none (noPerRunBrowser).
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

// rememberRawKey keeps the chat's raw run key for its live view; forgetRawKey drops it with the key.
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

// BrowserLive is the Manager's, for the API.
func (s *Service) BrowserLive(ctx context.Context, chatID string) (LiveTarget, error) {
	if s.rt == nil {
		return LiveTarget{}, ErrLiveNotRunning
	}
	return s.rt.BrowserLive(ctx, chatID)
}
