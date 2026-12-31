package api

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/auth"
)

func sendAs(h http.HandlerFunc, person, path, key string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPost, path, http.NoBody)
	if key != "" {
		r.Header.Set(sendKeyHeader, key)
	}
	w := httptest.NewRecorder()
	h(w, r.WithContext(auth.WithClaims(r.Context(), &auth.Claims{Email: person})))
	return w
}

func TestSendGate_ARepeatWaitsForTheFirstAndGetsItsAnswer(t *testing.T) {
	var gate sendGate
	var calls atomic.Int32
	started, release := make(chan struct{}), make(chan struct{})
	h := gate.once(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		close(started)
		<-release
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusAccepted)
		_, _ = io.WriteString(w, `{"id":"m1"}`)
	})
	answers := make(chan *httptest.ResponseRecorder, 2)
	send := func() { answers <- sendAs(h, "ana@example.com", "/chats/c1/messages", "k1") }
	go send()
	<-started
	go send()
	close(release)
	for range 2 {
		got := <-answers
		if got.Code != http.StatusAccepted || got.Body.String() != `{"id":"m1"}` || got.Header().Get("Content-Type") != "application/json" {
			t.Errorf("answer = %d %q %v", got.Code, got.Body, got.Header())
		}
	}
	if n := calls.Load(); n != 1 {
		t.Errorf("the message was taken %d times", n)
	}
}

func TestSendGate_WhatIsNotARepeat(t *testing.T) {
	var gate sendGate
	calls := 0
	h := gate.once(func(w http.ResponseWriter, _ *http.Request) {
		calls++
		w.WriteHeader(http.StatusAccepted)
	})
	sends := []struct{ person, path, key string }{
		{"ana@example.com", "/chats/c1/messages", "k1"},
		{"ana@example.com", "/chats/c1/messages", "k2"},
		{"ana@example.com", "/chats/c2/messages", "k1"},
		{"luis@example.com", "/chats/c1/messages", "k1"},
		{"ana@example.com", "/chats/c1/messages", ""},
		{"ana@example.com", "/chats/c1/messages", ""},
	}
	for _, s := range sends {
		sendAs(h, s.person, s.path, s.key)
	}
	if calls != len(sends) {
		t.Errorf("%d of %d sends were taken", calls, len(sends))
	}
}

func TestSendGate_ARefusedSendCanGoAgain(t *testing.T) {
	var gate sendGate
	status := http.StatusInternalServerError
	h := gate.once(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(status) })
	if got := sendAs(h, "ana@example.com", "/c", "k1").Code; got != http.StatusInternalServerError {
		t.Fatalf("first = %d", got)
	}
	status = http.StatusAccepted
	if got := sendAs(h, "ana@example.com", "/c", "k1").Code; got != http.StatusAccepted {
		t.Errorf("again = %d", got)
	}
}

func TestSendGate_ALongKeyIsRefused(t *testing.T) {
	var gate sendGate
	h := gate.once(func(http.ResponseWriter, *http.Request) { t.Error("taken") })
	if got := sendAs(h, "ana@example.com", "/c", strings.Repeat("k", maxSendKey+1)).Code; got != http.StatusBadRequest {
		t.Errorf("status = %d", got)
	}
}
