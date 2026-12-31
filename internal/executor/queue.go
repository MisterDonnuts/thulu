package executor

import (
	"context"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

type Job struct {
	ID      string `json:"id"`
	Engine  string `json:"engine"`
	Model   string `json:"model"`
	Own     bool   `json:"own"`
	System  string `json:"system"`
	Message string `json:"message"`
	Image   *Image `json:"image,omitempty"`
}

type Image struct {
	MediaType string `json:"media_type"`
	Data      string `json:"data_base64"`
}

type Reply struct {
	ID           string  `json:"id"`
	Text         string  `json:"text"`
	Error        string  `json:"error,omitempty"`
	InputTokens  int64   `json:"input_tokens"`
	OutputTokens int64   `json:"output_tokens"`
	CostUSD      float64 `json:"cost_usd"`
	Ms           int64   `json:"ms"`
}

var (
	ErrOffline error = apperr.Unavailable("executor.errors.host_offline")
	ErrTimeout error = apperr.Timeout("executor.errors.timeout")
)

type Queue struct {
	HostGrace time.Duration

	mu    sync.Mutex
	lanes map[string]*lane
}

type lane struct {
	jobs    chan Job
	waiting map[string]chan Reply
	polling int
}

const defaultHostGrace = 20 * time.Second

func NewQueue() *Queue { return &Queue{HostGrace: defaultHostGrace, lanes: map[string]*lane{}} }

func (q *Queue) lane(run string) *lane {
	l := q.lanes[run]
	if l == nil {
		l = &lane{jobs: make(chan Job, 1), waiting: map[string]chan Reply{}}
		q.lanes[run] = l
	}
	return l
}

func (q *Queue) Ask(ctx context.Context, run string, job Job, timeout time.Duration) (Reply, error) {
	out := make(chan Reply, 1)
	q.mu.Lock()
	l := q.lane(run)
	l.waiting[job.ID] = out
	q.mu.Unlock()
	defer func() {
		q.mu.Lock()
		delete(l.waiting, job.ID)
		if len(l.waiting) == 0 && l.polling == 0 {
			delete(q.lanes, run)
		}
		q.mu.Unlock()
	}()
	grace := time.NewTimer(q.HostGrace)
	defer grace.Stop()
	limit := time.NewTimer(timeout)
	defer limit.Stop()
	select {
	case l.jobs <- job:
	case <-grace.C:
		return Reply{}, ErrOffline
	case <-ctx.Done():
		return Reply{}, ErrTimeout
	}
	for {
		select {
		case r := <-out:
			return r, nil
		case <-grace.C:
			select {
			case <-l.jobs:
				return Reply{}, ErrOffline
			default:
			}
		case <-limit.C:
			return Reply{}, ErrTimeout
		case <-ctx.Done():
			return Reply{}, ErrTimeout
		}
	}
}

func (q *Queue) Next(ctx context.Context, run string, wait time.Duration) (Job, bool) {
	q.mu.Lock()
	l := q.lane(run)
	l.polling++
	q.mu.Unlock()
	defer func() {
		q.mu.Lock()
		l.polling--
		if len(l.waiting) == 0 && l.polling == 0 {
			delete(q.lanes, run)
		}
		q.mu.Unlock()
	}()
	t := time.NewTimer(wait)
	defer t.Stop()
	select {
	case j := <-l.jobs:
		return j, true
	case <-t.C:
	case <-ctx.Done():
	}
	return Job{}, false
}

func (q *Queue) Answer(run string, r Reply) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	l := q.lanes[run]
	if l == nil || l.waiting[r.ID] == nil {
		return false
	}
	select {
	case l.waiting[r.ID] <- r:
	default:
	}
	return true
}
