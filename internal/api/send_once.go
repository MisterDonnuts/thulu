package api

import (
	"bytes"
	"context"
	"net/http"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/internal/auth"
)

const (
	sendKeyHeader = "Idempotency-Key"
	maxSendKey    = 200
	sendKeptFor   = 10 * time.Minute
)

type sendGate struct {
	mu    sync.Mutex
	sends map[string]*heldSend
}

type heldSend struct {
	done        chan struct{}
	at          time.Time
	status      int
	contentType string
	body        []byte
}

func (g *sendGate) once(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		key := r.Header.Get(sendKeyHeader)
		if key == "" {
			next(w, r)
			return
		}
		if len(key) > maxSendKey {
			writeErrKey(w, r, http.StatusBadRequest, "api.chats.errors.send_key_too_long", "max", maxSendKey)
			return
		}
		author, err := auth.AuthorFromRequest(r)
		if err != nil {
			next(w, r)
			return
		}
		key = author.Label() + "\n" + r.URL.Path + "\n" + key
		send, first := g.claim(r.Context(), key)
		if send == nil {
			return
		}
		if !first {
			w.Header().Set("Content-Type", send.contentType)
			w.WriteHeader(send.status)
			_, _ = w.Write(send.body)
			return
		}
		tee := &teeWriter{ResponseWriter: w}
		defer func() { g.finish(key, send, tee) }()
		next(tee, r)
	}
}

func (g *sendGate) claim(ctx context.Context, key string) (send *heldSend, first bool) {
	for {
		g.mu.Lock()
		held, ok := g.sends[key]
		if !ok {
			g.forgetOld()
			held = &heldSend{done: make(chan struct{})}
			if g.sends == nil {
				g.sends = map[string]*heldSend{}
			}
			g.sends[key] = held
			g.mu.Unlock()
			return held, true
		}
		g.mu.Unlock()
		select {
		case <-held.done:
		case <-ctx.Done():
			return nil, false
		}
		if held.status != 0 {
			return held, false
		}
	}
}

func (g *sendGate) finish(key string, send *heldSend, tee *teeWriter) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if tee.status >= 200 && tee.status < 300 {
		send.at, send.status, send.body = time.Now(), tee.status, tee.body.Bytes()
		send.contentType = tee.Header().Get("Content-Type")
	} else {
		delete(g.sends, key)
	}
	close(send.done)
}

func (g *sendGate) forgetOld() {
	for key, send := range g.sends {
		if send.status != 0 && time.Since(send.at) > sendKeptFor {
			delete(g.sends, key)
		}
	}
}

type teeWriter struct {
	http.ResponseWriter
	status int
	body   bytes.Buffer
}

func (t *teeWriter) WriteHeader(status int) {
	if t.status == 0 {
		t.status = status
	}
	t.ResponseWriter.WriteHeader(status)
}

func (t *teeWriter) Write(p []byte) (int, error) {
	if t.status == 0 {
		t.status = http.StatusOK
	}
	t.body.Write(p)
	return t.ResponseWriter.Write(p)
}

func (t *teeWriter) Unwrap() http.ResponseWriter { return t.ResponseWriter }
