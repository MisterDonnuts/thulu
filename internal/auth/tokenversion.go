package auth

import (
	"context"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

const tokenVersionTTL = 5 * time.Second

type tokenVersionCache struct {
	ttl  time.Duration
	load func(ctx context.Context, userID string) (int, error)
	now  func() time.Time

	flight singleflight.Group

	mu      sync.Mutex
	entries map[string]tokenVersionEntry
	gen     uint64
}

type tokenVersionEntry struct {
	version int
	expires time.Time
}

func newTokenVersionCache(ttl time.Duration, load func(ctx context.Context, userID string) (int, error)) *tokenVersionCache {
	return &tokenVersionCache{
		ttl:     ttl,
		load:    load,
		now:     time.Now,
		entries: make(map[string]tokenVersionEntry),
	}
}

func (c *tokenVersionCache) get(ctx context.Context, userID string) (int, error) {
	if v, ok := c.cached(userID); ok {
		return v, nil
	}
	v, err, _ := c.flight.Do(userID, func() (any, error) {
		if v, ok := c.cached(userID); ok {
			return v, nil
		}
		c.mu.Lock()
		gen := c.gen
		c.mu.Unlock()

		version, loadErr := c.load(context.WithoutCancel(ctx), userID)
		if loadErr != nil {
			return 0, loadErr
		}

		c.mu.Lock()
		if c.gen == gen {
			c.entries[userID] = tokenVersionEntry{version: version, expires: c.now().Add(c.ttl)}
		}
		c.mu.Unlock()
		return version, nil
	})
	if err != nil {
		return 0, apperr.Wrap(err, "auth.errors.token_version_read")
	}
	version, _ := v.(int) //nolint:errcheck // type assertion ok-idiom; the flight only ever returns an int
	return version, nil
}

func (c *tokenVersionCache) cached(userID string) (int, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.entries[userID]
	if !ok {
		return 0, false
	}
	if !c.now().Before(e.expires) {
		delete(c.entries, userID)
		return 0, false
	}
	return e.version, true
}

func (c *tokenVersionCache) invalidate(userID string) {
	c.mu.Lock()
	delete(c.entries, userID)
	c.gen++
	c.mu.Unlock()
}
