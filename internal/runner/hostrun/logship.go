package hostrun

import (
	"bytes"
	"context"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/internal/logx"
)

const logShipEvery = time.Second

// Stays under the daemon's 4 MB per log call.
const maxLogBuffer = 2 << 20

// How long one log call may take, and the last one when the runner is on its way out.
const (
	logShipTimeout      = 30 * time.Second
	logShipQuickTimeout = 5 * time.Second
)

type logShipper struct {
	ctx   context.Context
	send  func(ctx context.Context, chunk []byte) error
	jobID string

	mu      sync.Mutex
	buf     bytes.Buffer
	timeout time.Duration
	stop    chan struct{}
	done    chan struct{}
}

func newLogShipper(ctx context.Context, c *Client, jobID string) *logShipper {
	return startShipper(ctx, jobID, func(ctx context.Context, chunk []byte) error {
		return c.Log(ctx, jobID, chunk)
	})
}

// newStdoutShipper sends a chat turn's engine output as it prints, each chunk with the bytes sent
// before it. A chunk that fails still counts: the daemon sees the gap and stops following live.
func newStdoutShipper(ctx context.Context, c *Client, jobID string) *logShipper {
	var sent int64
	return startShipper(ctx, jobID, func(ctx context.Context, chunk []byte) error {
		offset := sent
		sent += int64(len(chunk))
		return c.Stdout(ctx, jobID, offset, chunk)
	})
}

// send runs under the shipper's lock, one chunk at a time and in order.
func startShipper(ctx context.Context, jobID string, send func(context.Context, []byte) error) *logShipper {
	s := &logShipper{ctx: ctx, send: send, jobID: jobID, timeout: logShipTimeout, stop: make(chan struct{}), done: make(chan struct{})}
	go s.loop()
	return s
}

func (s *logShipper) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.buf.Len()+len(p) > maxLogBuffer {
		s.flushLocked()
	}
	s.buf.Write(p)
	return len(p), nil
}

func (s *logShipper) loop() {
	defer close(s.done)
	t := time.NewTicker(logShipEvery)
	defer t.Stop()
	for {
		select {
		case <-s.stop:
			s.mu.Lock()
			s.flushLocked()
			s.mu.Unlock()
			return
		case <-t.C:
			s.mu.Lock()
			s.flushLocked()
			s.mu.Unlock()
		}
	}
}

func (s *logShipper) flushLocked() {
	if s.buf.Len() == 0 {
		return
	}
	chunk := append([]byte(nil), s.buf.Bytes()...)
	s.buf.Reset()
	ctx, cancel := context.WithTimeout(s.ctx, s.timeout)
	defer cancel()
	// A failed chunk is dropped, not retried: the run matters more than its log.
	logx.Warn(s.send(ctx, chunk), "hostrun.log.ship_failed", "job", s.jobID, "bytes", len(chunk))
}

// close sends what is left; quick gives that last call logShipQuickTimeout.
func (s *logShipper) close(quick bool) {
	if quick {
		s.mu.Lock()
		s.timeout = logShipQuickTimeout
		s.mu.Unlock()
	}
	close(s.stop)
	<-s.done
}
