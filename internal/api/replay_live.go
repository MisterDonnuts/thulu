package api

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/internal/evidence"
)

const (
	replayLineMax  = 6 << 20
	replayQueueMax = 64
	replayPing     = 15 * time.Second
	replayFrame    = "frame"
)

var base64RE = regexp.MustCompile(`^[A-Za-z0-9+/]+={0,2}$`)

var replayEvents = map[string]bool{"session": true, "nav": true, "film": true, "film_step": true,
	"film_result": true, "film_waiting": true, replayFrame: true}

type replayMsg struct {
	event string
	data  []byte
}

func (m replayMsg) write(w io.Writer) error {
	_, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", m.event, m.data) //i18n:ignore SSE wire format
	return err
}

type replayViewer struct {
	mu    sync.Mutex
	queue []replayMsg
	frame []byte
	wake  chan struct{}
}

func (v *replayViewer) push(m replayMsg) {
	v.mu.Lock()
	if m.event == replayFrame {
		v.frame = m.data
	} else if v.queue = append(v.queue, m); len(v.queue) > replayQueueMax {
		v.queue = v.queue[len(v.queue)-replayQueueMax:]
	}
	v.mu.Unlock()
	select {
	case v.wake <- struct{}{}:
	default:
	}
}

func (v *replayViewer) take() []replayMsg {
	v.mu.Lock()
	defer v.mu.Unlock()
	out := v.queue
	v.queue = nil
	if v.frame != nil {
		out = append(out, replayMsg{replayFrame, v.frame})
		v.frame = nil
	}
	return out
}

type replayFeed struct {
	run     string
	last    map[string][]byte
	viewers map[*replayViewer]bool
}

type replayHub struct {
	mu    sync.Mutex
	feeds map[string]*replayFeed
}

func (h *replayHub) feed(batch string) *replayFeed {
	if h.feeds == nil {
		h.feeds = map[string]*replayFeed{}
	}
	f := h.feeds[batch]
	if f == nil {
		f = &replayFeed{last: map[string][]byte{}, viewers: map[*replayViewer]bool{}}
		h.feeds[batch] = f
	}
	return f
}

func (h *replayHub) begin(batch, run string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	f := h.feed(batch)
	f.run, f.last = run, map[string][]byte{}
}

func (h *replayHub) publish(batch, run string, m replayMsg) {
	h.mu.Lock()
	defer h.mu.Unlock()
	f := h.feeds[batch]
	if f == nil || f.run != run {
		return
	}
	f.last[m.event] = m.data
	for v := range f.viewers {
		v.push(m)
	}
}

func (h *replayHub) end(batch, run string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	f := h.feeds[batch]
	if f == nil || f.run != run {
		return
	}
	for v := range f.viewers {
		v.push(replayMsg{"film", []byte(`{"state":"ended"}`)})
	}
	f.run, f.last = "", map[string][]byte{}
	h.drop(batch, f)
}

func (h *replayHub) drop(batch string, f *replayFeed) {
	if f.run == "" && len(f.viewers) == 0 {
		delete(h.feeds, batch)
	}
}

func (h *replayHub) watch(batch string) (*replayViewer, func()) {
	h.mu.Lock()
	defer h.mu.Unlock()
	f := h.feed(batch)
	v := &replayViewer{wake: make(chan struct{}, 1)}
	for _, event := range []string{"session", "film", "film_step", "film_result", "nav", replayFrame} {
		if data := f.last[event]; data != nil {
			v.push(replayMsg{event, data})
		}
	}
	f.viewers[v] = true
	return v, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		delete(f.viewers, v)
		h.drop(batch, f)
	}
}

func parseReplayLine(line []byte) (replayMsg, bool) {
	var in struct {
		Event string          `json:"event"`
		Data  json.RawMessage `json:"data"`
	}
	if json.Unmarshal(line, &in) != nil || !replayEvents[in.Event] || len(in.Data) == 0 {
		return replayMsg{}, false
	}
	if in.Event == replayFrame {
		var b64 string
		if json.Unmarshal(in.Data, &b64) != nil || !base64RE.MatchString(b64) {
			return replayMsg{}, false
		}
		return replayMsg{replayFrame, []byte(b64)}, true
	}
	var buf bytes.Buffer
	if json.Compact(&buf, in.Data) != nil {
		return replayMsg{}, false
	}
	return replayMsg{in.Event, buf.Bytes()}, true
}

func isReplayLive(method, p string) bool {
	if !strings.HasSuffix(p, "/live") {
		return false
	}
	return (method == http.MethodPost && strings.HasPrefix(p, "/evidence/jobs/")) ||
		(method == http.MethodGet && strings.HasPrefix(p, "/evidence/batches/"))
}

func (s *Server) handleEvidenceJobLive(w http.ResponseWriter, r *http.Request) {
	ws, batch, ok := s.runnerBatch(w, r)
	if !ok {
		return
	}
	run := r.PathValue("run")
	if err := s.evidenceStore.RunAcceptsArtifacts(r.Context(), ws, batch, run); err != nil {
		writeEvidenceErr(w, r, err)
		return
	}
	s.replays.begin(batch, run)
	defer s.replays.end(batch, run)
	sc := bufio.NewScanner(r.Body)
	sc.Buffer(make([]byte, 0, 64<<10), replayLineMax)
	for sc.Scan() {
		if m, ok := parseReplayLine(sc.Bytes()); ok {
			s.replays.publish(batch, run, m)
		}
	}
	if errors.Is(sc.Err(), bufio.ErrTooLong) {
		writeErrKey(w, r, http.StatusRequestEntityTooLarge, "api.evidence.errors.live_too_large")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleEvidenceBatchLive(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.evidenceWorkspace(w, r)
	if !ok {
		return
	}
	batch := r.PathValue("id")
	if _, err := s.evidenceStore.BatchHeader(r.Context(), ws, batch); err != nil {
		writeEvidenceErr(w, r, err)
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

	v, stop := s.replays.watch(batch)
	defer stop()
	allowed := s.streamCredentialCheck(r)
	recheck := time.NewTicker(s.streamRecheckEvery())
	defer recheck.Stop()
	ping := time.NewTicker(replayPing)
	defer ping.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-recheck.C:
			if !allowed(r.Context()) || s.batchOver(r.Context(), ws, batch) {
				return
			}
		case <-ping.C:
			if _, err := fmt.Fprint(w, ": ping\n\n"); err != nil { //i18n:ignore SSE protocol
				return
			}
			flusher.Flush()
		case <-v.wake:
			for _, m := range v.take() {
				if m.write(w) != nil {
					return
				}
			}
			flusher.Flush()
		}
	}
}

func (s *Server) batchOver(ctx context.Context, ws, batch string) bool {
	b, err := s.evidenceStore.BatchHeader(ctx, ws, batch)
	return err != nil || (b.Status != evidence.BatchQueued && b.Status != evidence.BatchRunning)
}
