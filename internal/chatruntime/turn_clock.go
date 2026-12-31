package chatruntime

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

type turnClock struct {
	mu   sync.Mutex
	last time.Time
}

func newTurnClock() *turnClock {
	c := &turnClock{}
	c.touch()
	return c
}

func (m *Manager) clockFor(chatID string) (c *turnClock, held bool) {
	v, loaded := m.clocks.LoadOrStore(chatID, newTurnClock())
	c, ok := v.(*turnClock)
	if !ok {
		c = newTurnClock()
		m.clocks.Store(chatID, c)
		loaded = false
	}
	c.touch()
	return c, loaded
}

func (c *turnClock) touch() {
	c.mu.Lock()
	c.last = time.Now()
	c.mu.Unlock()
}

func (c *turnClock) idleFor() time.Duration {
	c.mu.Lock()
	defer c.mu.Unlock()
	return time.Since(c.last)
}

var errTurnIdle = apperr.New("chatruntime.errors.turn_quiet")

func (c *turnClock) watch(ctx context.Context, idle time.Duration, cut context.CancelCauseFunc) {
	tick := time.NewTicker(min(idle/4, 5*time.Second))
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			if c.idleFor() >= idle {
				cut(errTurnIdle)
				return
			}
		}
	}
}

func (m *Manager) KeepTurnAlive(chatID string) bool {
	v, ok := m.clocks.Load(chatID)
	if !ok {
		return false
	}
	c, ok := v.(*turnClock)
	if ok {
		c.touch()
	}
	return ok
}

func turnStopped(ctx context.Context, err error, idle, limit time.Duration) error {
	cause := context.Cause(ctx)
	switch {
	case errors.Is(cause, ErrTurnCanceled):
		return ErrTurnCanceled
	case err == nil:
		return nil
	case errors.Is(cause, errTurnIdle):
		return apperr.Unavailable("chatruntime.errors.turn_idle", "minutes", minutes(idle))
	case errors.Is(cause, context.DeadlineExceeded):
		return apperr.Unavailable("chatruntime.errors.turn_too_long", "minutes", minutes(limit))
	}
	return nil
}

func (m *Manager) armTurnClock(ctx context.Context, chatID string, idle time.Duration, stop context.CancelCauseFunc) func() {
	clock, held := m.clockFor(chatID)
	go clock.watch(ctx, idle, stop)
	return func() {
		if !held {
			m.clocks.Delete(chatID)
		}
	}
}

func minutes(d time.Duration) int { return max(int(d.Round(time.Minute)/time.Minute), 1) }
