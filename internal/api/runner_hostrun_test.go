package api

import (
	"context"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/runner/hostrun"
)

// The cleanup waits for Run to return: a runner stopped mid-run still saves leftovers into
// cfg.WorkDir and reports to the daemon, so it must finish before the temp dirs and the daemon go.
func runHostRunner(t *testing.T, cfg *hostrun.Config) context.Context {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = hostrun.New(cfg, "test").Run(ctx)
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(30 * time.Second):
			t.Error("the runner did not stop within 30 s of its context ending")
		}
	})
	return ctx
}
