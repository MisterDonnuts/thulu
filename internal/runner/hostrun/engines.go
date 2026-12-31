package hostrun

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/engine"
	"github.com/MisterDonnuts/thulu/internal/runner"
)

const engineProbeTimeout = 10 * time.Second

func machineEngines() []string {
	var out []string
	for _, name := range engine.Known() {
		if engine.MachineLoginOf(name) != nil {
			out = append(out, name)
		}
	}
	slices.Sort(out)
	return out
}

func probeEngines(ctx context.Context) []runner.EngineState {
	names := machineEngines()
	out := make([]runner.EngineState, 0, len(names))
	for _, name := range names {
		out = append(out, ProbeEngine(ctx, name))
	}
	return out
}

func ProbeEngine(ctx context.Context, name string) runner.EngineState {
	ml := engine.MachineLoginOf(name)
	if ml == nil {
		return runner.EngineState{Engine: name, CheckedAt: time.Now().UTC()}
	}
	return probeEngine(ctx, name, ml)
}

func probeEngine(ctx context.Context, name string, ml *engine.MachineLogin) runner.EngineState {
	st := runner.EngineState{Engine: name, CheckedAt: time.Now().UTC()}
	if _, err := exec.LookPath(ml.Binary); err != nil {
		return st
	}
	st.Installed, st.CanUpdate = true, len(ml.Update) > 0
	env := envList(loginEnv(name))
	if out, err := runCLI(ctx, env, ml.Version); err == nil {
		st.Version, _, _ = strings.Cut(strings.TrimSpace(string(out)), "\n")
	}
	out, runErr := runCLI(ctx, env, ml.Status)
	ls, err := ml.ParseStatus(out)
	if err != nil {
		if runErr != nil {
			err = apperr.Wrap(runErr, "hostrun.errors.engine_status", "binary", ml.Binary)
		}
		st.Error = apperr.Text(err)
		return st
	}
	st.LoggedIn, st.Email, st.Org, st.Method = ls.LoggedIn, ls.Email, ls.Org, ls.Method
	return st
}

func runCLI(ctx context.Context, env, argv []string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, engineProbeTimeout)
	defer cancel()
	cmd := engineCommand(ctx, argv)
	cmd.Env = env
	var out bytes.Buffer
	cmd.Stdout = &out
	err := runGrouped(cmd)
	return out.Bytes(), err
}

const probeWaitDelay = 2 * time.Second

func runGrouped(cmd *exec.Cmd) error {
	setProcessGroup(cmd)
	cmd.Cancel = func() error {
		kill(cmd)
		return nil
	}
	cmd.WaitDelay = probeWaitDelay
	return apperr.Wrap(cmd.Run(), "hostrun.errors.run_cli", "command", filepath.Base(cmd.Path))
}

func installedEngines() []string {
	var out []string
	for _, name := range machineEngines() {
		if _, err := exec.LookPath(engine.MachineLoginOf(name).Binary); err == nil {
			out = append(out, name)
		}
	}
	return out
}

func checkJobEngine(name string) error {
	if name == "" {
		name = engine.DefaultName
	}
	ml := engine.MachineLoginOf(name)
	if ml == nil {
		return apperr.Precondition("hostrun.errors.engine_unsupported", "engine", name)
	}
	if _, err := exec.LookPath(ml.Binary); err != nil {
		return apperr.Precondition("hostrun.errors.engine_missing", "engine", name, "binary", ml.Binary)
	}
	return nil
}

func loginEnv(engineName string) map[string]string {
	m := map[string]string{}
	for _, kv := range os.Environ() {
		if k, v, ok := strings.Cut(kv, "="); ok {
			m[k] = v
		}
	}
	withoutLoginOverrides(m, engineName)
	return m
}

func envList(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for k, v := range m {
		out = append(out, k+"="+v)
	}
	return out
}

func withoutLoginOverrides(env map[string]string, engineName string) {
	if engineName == "" {
		engineName = engine.DefaultName
	}
	eng, err := engine.Get(engineName)
	if err != nil {
		return
	}
	for _, v := range engine.MachineLoginClears(eng.Capabilities()) {
		delete(env, v)
	}
}

func engineCommand(ctx context.Context, argv []string) *exec.Cmd {
	return exec.CommandContext(ctx, argv[0], argv[1:]...) //nolint:gosec // G204: argv comes from the engine registry
}
