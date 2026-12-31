package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/chatruntime"
)

const (
	browserActTimeout  = 10 * time.Second
	browserHoldTimeout = 2 * time.Second
	browserActMax      = 8 << 10
	browserHintMax     = 1000
)

func (s *Server) registerChatBrowserRoutes(mux *http.ServeMux, rr roleGate) {
	mux.HandleFunc("GET /chats/{id}/browser/live", rr(auth.RoleViewer, s.handleChatBrowserLive))
	mux.HandleFunc("POST /chats/{id}/browser/answer", rr(auth.RoleDeveloper, s.handleChatBrowserAnswer))
	mux.HandleFunc("POST /chats/{id}/browser/point", rr(auth.RoleDeveloper, s.handleChatBrowserPoint))
}

func (s *Server) handleChatBrowserAnswer(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Pick string `json:"pick"`
		Hint string `json:"hint"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	body.Pick, body.Hint = cutRunes(strings.TrimSpace(body.Pick), 20), cutRunes(strings.TrimSpace(body.Hint), browserHintMax)
	if body.Pick == "" && body.Hint == "" {
		writeErrKey(w, r, http.StatusBadRequest, "api.chats.errors.browser_answer_empty")
		return
	}
	s.actOnBrowser(w, r, "answer", body)
}

func (s *Server) handleChatBrowserPoint(w http.ResponseWriter, r *http.Request) {
	var body struct {
		X float64 `json:"x"`
		Y float64 `json:"y"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	s.actOnBrowser(w, r, "point", body)
}

func (s *Server) actOnBrowser(w http.ResponseWriter, r *http.Request, act string, body any) {
	if !s.chatRequired(w, r) {
		return
	}
	if _, ok := requirePerson(w, r, "api.chats.labels.browser_act"); !ok {
		return
	}
	c, ok := s.chatForCaller(w, r, r.PathValue("id"))
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), browserActTimeout)
	defer cancel()
	target, err := chatBrowserLive(s, ctx, c.ID)
	if err != nil {
		code := chatruntime.LiveCode(err)
		if code == "" {
			code = liveNotRunning
		}
		writeErrKey(w, r, http.StatusConflict, liveMessageKeys[code])
		return
	}
	status, reply := postToBrowser(ctx, target, act, body)
	switch status {
	case http.StatusOK:
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(reply)
	case http.StatusConflict:
		writeErrKey(w, r, http.StatusConflict, "api.chats.errors.browser_not_waiting")
	case http.StatusNotFound, http.StatusMethodNotAllowed:
		writeErrKey(w, r, http.StatusConflict, liveMessageKeys[liveOldBrowser])
	default:
		writeErrKey(w, r, http.StatusBadGateway, liveMessageKeys[liveUnreachable])
	}
}

func (s *Server) holdRecordingBrowser(ctx context.Context, chatID string) {
	if s.evidenceStore == nil {
		return
	}
	if _, open := s.evidenceStore.OpenRecordingExecutor(ctx, chatID); !open {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, browserHoldTimeout)
	defer cancel()
	if target, err := chatBrowserLive(s, ctx, chatID); err == nil {
		postToBrowser(ctx, target, "hold", struct{}{})
	}
}

func postToBrowser(ctx context.Context, target chatruntime.LiveTarget, act string, body any) (status int, reply []byte) {
	raw, err := json.Marshal(body)
	if err != nil {
		return 0, nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target.URL+"/"+act, bytes.NewReader(raw))
	if err != nil {
		return 0, nil
	}
	for k, vs := range target.Header {
		for _, v := range vs {
			req.Header.Add(k, v)
		}
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := liveUpstreamClient.Do(req)
	if err != nil {
		return 0, nil
	}
	defer resp.Body.Close()
	reply, err = io.ReadAll(io.LimitReader(resp.Body, browserActMax))
	if err != nil || (resp.StatusCode == http.StatusOK && !json.Valid(reply)) {
		return 0, nil
	}
	return resp.StatusCode, reply
}
