package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"time"

	"github.com/MisterDonnuts/thulu/internal/chatruntime"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/netguard"
)

// The live view of a chat agent's browser ("Nuevo caso"): the daemon relays thulu-browser's GET /live
// (server-sent events: frames, the take's steps and checks, tool activity) to the person who sees
// the chat. The chat's raw run key opens it upstream and never reaches the browser.

// Codes of the `unavailable` event, each with its api.chats.errors.browser_live_<code> text.
const (
	liveNotRunning      = "not_running"
	liveKeyLost         = "key_lost"
	liveNoSharedBrowser = "no_shared_browser"
	livePerRunDocker    = "per_run_docker"
	liveOldImage        = "old_image"
	liveOldBrowser      = "old_browser"
	liveNoBrowser       = "no_browser"
	liveRefused         = "refused"
	liveBusy            = "busy"
	liveUnreachable     = "unreachable"
)

// Literal keys, so the catalog guard sees each one used.
var liveMessageKeys = map[string]string{
	liveNotRunning:      "api.chats.errors.browser_live_not_running",
	liveKeyLost:         "api.chats.errors.browser_live_key_lost",
	liveNoSharedBrowser: "api.chats.errors.browser_live_no_shared_browser",
	livePerRunDocker:    "api.chats.errors.browser_live_per_run_docker",
	liveOldImage:        "api.chats.errors.browser_live_old_image",
	liveOldBrowser:      "api.chats.errors.browser_live_old_browser",
	liveNoBrowser:       "api.chats.errors.browser_live_no_browser",
	liveRefused:         "api.chats.errors.browser_live_refused",
	liveBusy:            "api.chats.errors.browser_live_busy",
	liveUnreachable:     "api.chats.errors.browser_live_unreachable",
}

var liveSessionRE = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

// Overridden in tests: where the chat's browser streams from, and the client that reads it (no
// timeout: the stream lasts as long as someone watches; the request context bounds it).
var (
	chatBrowserLive = func(s *Server, ctx context.Context, chatID string) (chatruntime.LiveTarget, error) {
		return s.chatSvc.BrowserLive(ctx, chatID)
	}
	liveUpstreamClient = &http.Client{Transport: netguard.NewInternal().Transport()}
)

func (s *Server) handleChatBrowserLive(w http.ResponseWriter, r *http.Request) {
	if !s.chatRequired(w, r) {
		return
	}
	// Frames show the app's data: people only.
	if _, ok := requirePerson(w, r, "api.chats.labels.browser_live"); !ok {
		return
	}
	c, ok := s.chatForCaller(w, r, r.PathValue("id"))
	if !ok {
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeErrKey(w, r, http.StatusInternalServerError, "api.sse.errors.streaming_unsupported")
		return
	}
	setSSEHeaders(w)
	w.Header().Set("Cache-Control", "no-cache, no-transform") //i18n:ignore HTTP header value
	w.WriteHeader(http.StatusOK)
	_, _ = fmt.Fprint(w, ": connected\n\n") //i18n:ignore SSE comment, not a message
	flusher.Flush()

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	resp, code := s.openLiveUpstream(ctx, r, c.ID)
	if code != "" {
		writeLiveUnavailable(w, r, code)
		flusher.Flush()
		return
	}
	if resp == nil { // the person left while it was opening
		return
	}
	defer resp.Body.Close()

	go s.watchLiveStream(ctx, cancel, r, c.ID)
	copyFlushing(w, flusher, resp.Body)
}

// openLiveUpstream opens the chat browser's stream. A non-empty code is the `unavailable` event to
// send instead; a nil response with no code means the request context ended.
func (s *Server) openLiveUpstream(ctx context.Context, r *http.Request, chatID string) (*http.Response, string) {
	target, err := chatBrowserLive(s, ctx, chatID)
	if err != nil {
		if code := chatruntime.LiveCode(err); code != "" {
			return nil, code
		}
		return nil, liveNotRunning
	}
	u, err := url.Parse(target.URL)
	if err != nil {
		return nil, liveUnreachable
	}
	if sess := r.URL.Query().Get("session"); liveSessionRE.MatchString(sess) {
		u.RawQuery = url.Values{"session": {sess}}.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), http.NoBody)
	if err != nil {
		return nil, liveUnreachable
	}
	for k, vs := range target.Header {
		for _, v := range vs {
			req.Header.Add(k, v)
		}
	}
	req.Header.Set("Accept", "text/event-stream")
	resp, err := liveUpstreamClient.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ""
		}
		return nil, liveUnreachable
	}
	if code := liveUpstreamRefusal(resp, target.ViaExec); code != "" {
		_ = resp.Body.Close()
		return nil, code
	}
	return resp, ""
}

func writeLiveUnavailable(w http.ResponseWriter, r *http.Request, code string) {
	key, ok := liveMessageKeys[code]
	if !ok {
		code, key = liveUnreachable, liveMessageKeys[liveUnreachable]
	}
	data, err := json.Marshal(struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	}{code, i18n.TCtx(r.Context(), key)})
	if err != nil {
		return
	}
	_, _ = fmt.Fprintf(w, "event: unavailable\ndata: %s\n\n", data) //i18n:ignore SSE wire format
}

func copyFlushing(w http.ResponseWriter, flusher http.Flusher, body io.Reader) {
	buf := make([]byte, 32<<10)
	for {
		n, rerr := body.Read(buf)
		if n > 0 {
			if _, werr := w.Write(buf[:n]); werr != nil {
				return
			}
			flusher.Flush()
		}
		if rerr != nil {
			return
		}
	}
}

func mediaType(h http.Header) string {
	mt, _, err := mime.ParseMediaType(h.Get("Content-Type"))
	if err != nil {
		return ""
	}
	return mt
}

// liveUpstreamRefusal maps an upstream answer that is not a stream to an `unavailable` code.
func liveUpstreamRefusal(resp *http.Response, viaExec bool) string {
	switch resp.StatusCode {
	case http.StatusOK:
		if mediaType(resp.Header) != "text/event-stream" {
			return liveOldBrowser
		}
		return ""
	case http.StatusUnauthorized, http.StatusForbidden:
		return liveRefused
	case http.StatusTooManyRequests:
		return liveBusy
	case http.StatusMethodNotAllowed:
		if viaExec {
			return liveOldImage
		}
		return liveOldBrowser
	case http.StatusNotFound:
		if !viaExec {
			return liveOldBrowser
		}
		// The exec agent's own 404 is JSON (no browser in the pod); an image from before the live
		// view has no such route at all.
		if mediaType(resp.Header) == "application/json" {
			return liveNoBrowser
		}
		return liveOldImage
	}
	return liveUnreachable
}

// watchLiveStream ends the stream when the person's credential goes (sign-out, removal, a bumped
// token version) or the chat stops being theirs to see.
func (s *Server) watchLiveStream(ctx context.Context, cancel context.CancelFunc, r *http.Request, chatID string) {
	check := s.streamCredentialCheck(r)
	viewer := chatViewer(r)
	t := time.NewTicker(s.streamRecheckEvery())
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if !check(ctx) {
				cancel()
				return
			}
			c, err := s.chatSvc.Store().GetChat(ctx, chatID)
			if err != nil || c == nil || !c.VisibleTo(viewer) {
				cancel()
				return
			}
		}
	}
}
