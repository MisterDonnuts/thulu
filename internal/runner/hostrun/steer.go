package hostrun

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"time"

	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/runner"
)

// Must match the entrypoint's default STEER_QUEUE, which steer-driver.js reads.
func steerDir(root string) string { return filepath.Join(root, ".steer") }

const steerQueueFile = "queue.jsonl"

const (
	steerLockTries = 100
	steerLockWait  = 50 * time.Millisecond
	steerRetryWait = 2 * time.Second
)

func createSteerQueue(root string) error {
	if err := os.MkdirAll(steerDir(root), 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(filepath.Join(steerDir(root), steerQueueFile), os.O_WRONLY|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	return f.Close()
}

// Takes the lock steer-driver.js takes. Never creates the directory: a missing one is a job whose
// folder is gone, and recreating it would report a finished run as reached.
func appendSteer(root string, line []byte) string {
	dir := steerDir(root)
	lock := filepath.Join(dir, "lock")
	locked := false
	for i := 0; i < steerLockTries && !locked; i++ {
		err := os.Mkdir(lock, 0o700)
		switch {
		case err == nil:
			locked = true
		case errors.Is(err, fs.ErrNotExist):
			return runner.SteerSealed
		case !errors.Is(err, fs.ErrExist):
			return runner.SteerFailed
		default:
			time.Sleep(steerLockWait)
		}
	}
	if !locked {
		return runner.SteerLocked
	}
	defer func() { logx.Warn(os.Remove(lock), "hostrun.log.steer_unlock_failed", "path", lock) }()
	if _, err := os.Stat(filepath.Join(dir, "closed")); err == nil {
		return runner.SteerSealed
	}
	q := filepath.Join(dir, steerQueueFile)
	f, err := os.OpenFile(filepath.Clean(q), os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600)
	if err != nil {
		return runner.SteerFailed
	}
	_, werr := f.Write(line)
	if cerr := f.Close(); werr == nil {
		werr = cerr
	}
	if werr != nil {
		return runner.SteerFailed
	}
	return runner.SteerAppended
}

func (j *job) steerLoop(ctx context.Context) {
	written := map[string]bool{}
	var acks []runner.SteerAck
	for ctx.Err() == nil {
		resp, err := j.r.client.Steer(ctx, j.spec.ID, acks)
		if err != nil {
			if isNotHeld(err) || ctx.Err() != nil {
				return
			}
			log.Printf("[runner] %s", i18n.Log("hostrun.log.steer_failed", "job", j.spec.ID, "err", err))
			select {
			case <-ctx.Done():
				return
			case <-time.After(steerRetryWait):
			}
			continue
		}
		if resp.Done {
			return
		}
		acks = nil
		for _, m := range resp.Messages {
			acks = append(acks, runner.SteerAck{ID: m.ID, Result: j.appendOnce(written, m.Line)})
		}
	}
}

func (j *job) appendOnce(written map[string]bool, line string) string {
	id := payloadID(line)
	if id != "" && written[id] {
		return runner.SteerAppended
	}
	res := appendSteer(j.root, []byte(line))
	if res == runner.SteerAppended && id != "" {
		written[id] = true
	}
	return res
}

func payloadID(line string) string {
	var p struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal([]byte(line), &p); err != nil {
		return ""
	}
	return p.ID
}
