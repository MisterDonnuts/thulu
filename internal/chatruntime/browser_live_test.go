package chatruntime

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/browserrun"
	"github.com/MisterDonnuts/thulu/internal/chat"
	"github.com/MisterDonnuts/thulu/internal/mcp"
)

func perRunBrowserConfig(t *testing.T) browserrun.Config {
	t.Helper()
	cfg, err := browserrun.ConfigFromEnv(func(k string) string {
		if k == browserrun.EnvMode {
			return string(browserrun.ModePerRun)
		}
		return ""
	})
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

// credentialForwarder forwards the MCP URLs and the run credential as the daemon does. It and
// perRunBrowserConfig live in an untagged file because the foss build's tests use them too
// (mcpenv_test.go is !foss).
func credentialForwarder() *mcp.Forwarder {
	fwd := mcp.NewForwarder()
	fwd.SetMany(map[string]string{
		"MCP_OCTOPUS_API_URL":  "http://octopus-api:3013/sse",
		"MCP_THULU_GITHUB_URL": "http://thulu-github:3012/sse",
		browserrun.URLEnv:      "http://thulu-browser:3000/sse",
	})
	fwd.SetForwardsCredential("octopus-api", true)
	fwd.SetForwardsCredential("thulu-github", true)
	return fwd
}

func liveRig(t *testing.T) (*keyRig, *chat.Chat) {
	t.Helper()
	r := newKeyRig(t)
	r.mgr.mcpFwd = credentialForwarder()
	c := &chat.Chat{ID: "chat-live", WorkspaceID: "ws-1", AgentType: "manager"}
	if _, err := r.mgr.ExecTurn(context.Background(), c, testAgent(), AcquireOpts{}, "hola"); err != nil {
		t.Fatalf("ExecTurn: %v", err)
	}
	return r, c
}

func TestBrowserLiveSharedReadsTheForwardersBrowserWithTheChatsKey(t *testing.T) {
	r, c := liveRig(t)
	target, err := r.mgr.BrowserLive(context.Background(), c.ID)
	if err != nil {
		t.Fatalf("BrowserLive: %v", err)
	}
	if target.URL != "http://thulu-browser:3000/live" {
		t.Errorf("URL = %q, want the forwarder's host with /sse replaced by /live", target.URL)
	}
	r.mu.Lock()
	raw := r.env["OCTOPUS_API_KEY"]
	r.mu.Unlock()
	if got := target.Header.Get("X-API-Key"); got == "" || got != raw {
		t.Errorf("X-API-Key = %q, want the chat container's run key", got)
	}
}

func TestBrowserLiveForgetsTheKeyWhenTheContainerGoes(t *testing.T) {
	r, c := liveRig(t)
	if err := r.mgr.Evict(context.Background(), c.ID); err != nil {
		t.Fatalf("Evict: %v", err)
	}
	if _, err := r.mgr.BrowserLive(context.Background(), c.ID); LiveCode(err) != "not_running" {
		t.Errorf("after evict: err = %v (%q), want not_running", err, LiveCode(err))
	}
	r.mgr.keyMu.Lock()
	_, kept := r.mgr.rawByChat[c.ID]
	r.mgr.keyMu.Unlock()
	if kept {
		t.Error("the raw key outlived its container")
	}
}

func TestBrowserLiveWithoutTheKeyAfterARestart(t *testing.T) {
	r, c := liveRig(t)
	r.mgr.keyMu.Lock()
	delete(r.mgr.rawByChat, c.ID)
	r.mgr.keyMu.Unlock()
	if _, err := r.mgr.BrowserLive(context.Background(), c.ID); LiveCode(err) != "key_lost" {
		t.Errorf("err = %v, want key_lost", err)
	}
}

func TestBrowserLiveUnavailableCases(t *testing.T) {
	r, c := liveRig(t)
	r.mgr.noPerRunBrowser = true
	if _, err := r.mgr.BrowserLive(context.Background(), c.ID); LiveCode(err) != LivePerRunDocker {
		t.Errorf("Docker per-run: err = %v, want per_run_docker", err)
	}
	r.mgr.noPerRunBrowser = false
	r.mgr.mcpFwd = nil
	if _, err := r.mgr.BrowserLive(context.Background(), c.ID); LiveCode(err) != LiveNoSharedBrowser {
		t.Errorf("no forwarder: err = %v, want no_shared_browser", err)
	}
	if _, err := r.mgr.BrowserLive(context.Background(), "chat-nobody"); LiveCode(err) != "not_running" {
		t.Errorf("unknown chat: err = %v, want not_running", err)
	}
}

func TestBrowserLiveRunnerChatUsesTheSharedBrowserEvenInPerRunMode(t *testing.T) {
	r := newKeyRig(t)
	r.mgr.mcpFwd = credentialForwarder()
	r.mgr.browser = perRunBrowserConfig(t)
	now := time.Now().UTC()
	id := machineChatPrefix + "r1-abc"
	if err := r.mgr.store.Upsert(&Runtime{ChatID: "chat-m", WorkspaceID: "ws-1", AgentType: "manager",
		ContainerID: id, Status: StatusReady, CreatedAt: now, LastActivityAt: now}); err != nil {
		t.Fatal(err)
	}
	r.mgr.rememberRawKey("chat-m", "oct_machine")
	target, err := r.mgr.BrowserLive(context.Background(), "chat-m")
	if err != nil {
		t.Fatalf("BrowserLive: %v", err)
	}
	if target.URL != "http://thulu-browser:3000/live" || target.Header.Get("X-API-Key") != "oct_machine" {
		t.Errorf("target = %+v, want the shared browser with the chat's key", target)
	}
}

type fakeLiveBackend struct {
	backend
	pod string
}

func (f *fakeLiveBackend) BrowserLive(_ context.Context, pod string) (LiveTarget, error) {
	f.pod = pod
	h := http.Header{}
	h.Set("Authorization", "Bearer exec-token")
	return LiveTarget{URL: "http://" + pod + ".ns.svc:8587/browser/live", Header: h}, nil
}

func TestBrowserLivePerRunGoesThroughThePod(t *testing.T) {
	r, c := liveRig(t)
	r.mgr.browser = perRunBrowserConfig(t)
	fake := &fakeLiveBackend{backend: r.mgr.backend}
	r.mgr.backend = fake
	target, err := r.mgr.BrowserLive(context.Background(), c.ID)
	if err != nil {
		t.Fatalf("BrowserLive: %v", err)
	}
	rt, _ := r.mgr.store.Get(c.ID)
	if fake.pod != rt.ContainerID {
		t.Errorf("asked pod %q, want %q", fake.pod, rt.ContainerID)
	}
	if target.Header.Get("Authorization") != "Bearer exec-token" || target.Header.Get("X-API-Key") == "" {
		t.Errorf("headers = %v, want the exec bearer plus the chat's key", target.Header)
	}
	r.mgr.backend = fake.backend
	if _, err := r.mgr.BrowserLive(context.Background(), c.ID); LiveCode(err) != LivePerRunDocker {
		t.Errorf("a backend with no live view: err = %v, want per_run_docker", err)
	}
}
