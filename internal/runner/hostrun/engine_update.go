package hostrun

import (
	"bytes"
	"context"
	"log"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/internal/engine"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/runner"
)

const (
	engineUpdateTimeout = 10 * time.Minute
	engineUpdateTail    = 600
)

type engineUpdates struct {
	mu   sync.Mutex
	last map[string]runner.EngineUpdateState
}

func (u *engineUpdates) start(engineName, id string) bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	if prev, ok := u.last[engineName]; ok && (prev.ID == id || prev.State == runner.EngineUpdateRunning) {
		return false
	}
	u.setLocked(engineName, runner.EngineUpdateState{ID: id, State: runner.EngineUpdateRunning})
	return true
}

func (u *engineUpdates) set(engineName string, st runner.EngineUpdateState) {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.setLocked(engineName, st)
}

func (u *engineUpdates) setLocked(engineName string, st runner.EngineUpdateState) {
	if u.last == nil {
		u.last = map[string]runner.EngineUpdateState{}
	}
	st.At = time.Now().UTC()
	u.last[engineName] = st
}

func (u *engineUpdates) stamp(states []runner.EngineState) []runner.EngineState {
	u.mu.Lock()
	defer u.mu.Unlock()
	for i := range states {
		if st, ok := u.last[states[i].Engine]; ok {
			states[i].Update = &st
		}
	}
	return states
}

func (r *Runner) updateEngines(ctx context.Context, reqs []runner.EngineUpdate) {
	started := false
	for _, req := range reqs {
		if !slices.Contains(machineEngines(), req.Engine) || !r.engUpd.start(req.Engine, req.ID) {
			continue
		}
		started = true
		go func() {
			log.Printf("[runner] %s", i18n.Log("hostrun.log.engine_update_started", "engine", req.Engine))
			st := updateEngine(ctx, req.Engine)
			st.ID = req.ID
			log.Printf("[runner] %s", i18n.Log("hostrun.log.engine_update_finished",
				"engine", req.Engine, "state", st.State, "detail", st.Detail))
			r.engUpd.set(req.Engine, st)
			r.kickInventory()
		}()
	}
	if started {
		r.kickInventory()
	}
}

func updateEngine(ctx context.Context, name string) runner.EngineUpdateState {
	ml := engine.MachineLoginOf(name)
	if ml == nil || len(ml.Update) == 0 {
		return runner.EngineUpdateState{State: runner.EngineUpdateFailed,
			Detail: i18n.Text("hostrun.errors.engine_update_unsupported", "engine", name)}
	}
	ctx, cancel := context.WithTimeout(ctx, engineUpdateTimeout)
	defer cancel()
	cmd := engineCommand(ctx, ml.Update)
	cmd.Env = envList(loginEnv(name))
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	err := runGrouped(cmd)
	st := runner.EngineUpdateState{State: runner.EngineUpdateDone, Detail: outputEnd(out.String())}
	if err != nil {
		st.State = runner.EngineUpdateFailed
		if st.Detail == "" {
			st.Detail = err.Error()
		}
	}
	return st
}

var ansiSeq = regexp.MustCompile(`\x1b\[[0-9;?]*[\x20-\x2f]*[\x40-\x7e]`)

func outputEnd(s string) string {
	r := []rune(strings.TrimSpace(ansiSeq.ReplaceAllString(s, "")))
	if len(r) > engineUpdateTail {
		r = r[len(r)-engineUpdateTail:]
	}
	return string(r)
}
