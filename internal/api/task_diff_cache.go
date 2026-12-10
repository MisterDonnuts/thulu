package api

import (
	"context"
	"sync"
	"time"

	"golang.org/x/sync/semaphore"
	"golang.org/x/sync/singleflight"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/project"
)

// What the Cambios tab costs the daemon: an LRU of computed diffs, at most two diffs read at once,
// and one read per key however many tabs ask for it.
//
// A key names a fixed (base, head, from, path, locks) tuple, so an entry never goes stale: there is
// no invalidation, only eviction by bytes. The value is the computed project.TaskDiff, never
// mutated after it is stored; the handler builds the response from it.
const (
	diffCacheMaxBytes = 32 << 20
	diffConcurrency   = 2
	diffAcquireWait   = 20 * time.Second
	// The git calls of one computation, after the slot is taken.
	diffComputeWait = 30 * time.Second
)

var errDiffBusy = apperr.Unavailable("api.diff.errors.busy")

type taskDiffCache struct {
	mu       sync.Mutex
	items    map[string]*diffCacheEntry
	newest   *diffCacheEntry // the recency list runs newest → oldest through next
	oldest   *diffCacheEntry
	bytes    int
	maxBytes int
	sem      *semaphore.Weighted
	group    singleflight.Group
}

type diffCacheEntry struct {
	key        string
	diff       project.TaskDiff
	size       int
	prev, next *diffCacheEntry
}

func newTaskDiffCache(maxBytes int) *taskDiffCache {
	return &taskDiffCache{
		items:    map[string]*diffCacheEntry{},
		maxBytes: maxBytes,
		sem:      semaphore.NewWeighted(diffConcurrency),
	}
}

func (c *taskDiffCache) unlink(e *diffCacheEntry) {
	if e.prev != nil {
		e.prev.next = e.next
	} else {
		c.newest = e.next
	}
	if e.next != nil {
		e.next.prev = e.prev
	} else {
		c.oldest = e.prev
	}
	e.prev, e.next = nil, nil
}

func (c *taskDiffCache) pushNewest(e *diffCacheEntry) {
	e.next = c.newest
	if c.newest != nil {
		c.newest.prev = e
	}
	c.newest = e
	if c.oldest == nil {
		c.oldest = e
	}
}

// The cache is built on first use so New does not change.
func (s *Server) taskDiffs() *taskDiffCache {
	s.diffCacheOnce.Do(func() { s.diffCache = newTaskDiffCache(diffCacheMaxBytes) })
	return s.diffCache
}

func (c *taskDiffCache) get(key string) (project.TaskDiff, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.items[key]
	if !ok {
		return project.TaskDiff{}, false
	}
	c.unlink(e)
	c.pushNewest(e)
	return e.diff, true
}

func (c *taskDiffCache) put(key string, d project.TaskDiff) {
	size := diffSize(d)
	if size > c.maxBytes {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if old, ok := c.items[key]; ok {
		c.bytes -= old.size
		c.unlink(old)
		delete(c.items, key)
	}
	e := &diffCacheEntry{key: key, diff: d, size: size}
	c.items[key] = e
	c.pushNewest(e)
	c.bytes += size
	for c.bytes > c.maxBytes && c.oldest != nil {
		last := c.oldest
		c.unlink(last)
		delete(c.items, last.key)
		c.bytes -= last.size
	}
}

// What an entry holds in memory, roughly: the patches plus a fixed cost per file.
func diffSize(d project.TaskDiff) int {
	n := 256
	for i := range d.Files {
		n += 160 + len(d.Files[i].Path) + len(d.Files[i].Patch)
	}
	return n
}

// compute runs fn once per key across concurrent callers, inside one of the diffConcurrency slots.
// Waiting longer than diffAcquireWait for a slot answers errDiffBusy. fn gets a context detached
// from the first caller's request, so a closed tab does not fail the others waiting on the same
// key.
func (c *taskDiffCache) compute(ctx context.Context, key string, fn func(ctx context.Context) ([]any, error)) ([]any, error) {
	ch := c.group.DoChan(key, func() (any, error) {
		base := context.WithoutCancel(ctx)
		wait, cancel := context.WithTimeout(base, diffAcquireWait)
		defer cancel()
		if err := c.sem.Acquire(wait, 1); err != nil {
			return nil, errDiffBusy
		}
		defer c.sem.Release(1)
		run, cancelRun := context.WithTimeout(base, diffComputeWait)
		defer cancelRun()
		return fn(run)
	})
	select {
	case res := <-ch:
		vals, ok := res.Val.([]any)
		if res.Err != nil || !ok {
			// !ok only with an error: fn returns []any.
			return nil, res.Err
		}
		return vals, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}
