package api

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"log"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/filters"

	"github.com/MisterDonnuts/thulu/internal/agent"
	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/dockerx"
	"github.com/MisterDonnuts/thulu/internal/engine"
	"github.com/MisterDonnuts/thulu/internal/enginecache"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/runner"
	"github.com/MisterDonnuts/thulu/internal/task"
	"github.com/MisterDonnuts/thulu/internal/types"
)

type taskLauncher struct {
	srv *Server
}

func (l *taskLauncher) FindAgentType(workspaceID, name string) *types.AgentType {
	return types.FindAgent(l.srv.agents(workspaceID), name)
}

func (l *taskLauncher) LaunchForStage(
	ctx context.Context,
	_ *task.Task,
	stage task.Stage,
	agentType *types.AgentType,
	env map[string]string,
	worktreePaths map[string]string,
	stagePaths map[string]string,
	workspaceReadOnly bool,
) (string, string, string, error) {
	if env == nil {
		env = map[string]string{}
	}
	env["STAGE"] = string(stage)

	overlayHostAuth(ctx, env, agentType)

	params := types.LaunchParams{
		Env:               env,
		NoBuild:           true,
		WorkspacePaths:    worktreePaths,
		StagePaths:        stagePaths,
		WorkspaceReadOnly: workspaceReadOnly,
	}
	if ws := env["WORKSPACE_ID"]; ws != "" {
		params.EngineCacheScope = enginecache.WorkspaceScope(ws)
	}
	vols, mountErr := personalLoginMount(env)
	if mountErr != nil {
		return "", "", "", mountErr
	}
	params.NamedVolumes = append(params.NamedVolumes, vols...)
	if kind := env[task.EnvLaunchKind]; kind != "" {
		params.LabelOverrides = map[string]string{task.LabelLaunchKind: kind}
	}

	if l.srv.settingsStore != nil {
		params.Resources = l.srv.settingsStore.AgentResourceCaps(ctx)
	}

	dataRoot := ""
	if dv := strings.TrimSpace(os.Getenv("OCTOPUS_DATA_VOLUME")); dv != "" {
		params.UseCopyMode = true
		params.DataVolume = dv
		params.OutputContainerPath = "/workspace/runs/" + env["INSTANCE_ID"]
		dataRoot = l.srv.projectStore.DataRoot()
		params.WorkspacePaths = types.VolumeSubpaths("launch", dataRoot, worktreePaths)
		params.StagePaths = types.VolumeSubpaths("launch", dataRoot, stagePaths)
	}
	params.AddWorktreeGit("launch", worktreePaths, dataRoot)

	if err := l.pullRunBrowserImage(ctx, env); err != nil {
		return "", "", "", err
	}
	containerID, err := types.Launch(ctx, l.srv.docker, *agentType, params)
	if err != nil {
		return "", "", "", err
	}
	if len(containerID) > 12 {
		containerID = containerID[:12]
	}
	if err := l.attachRunBrowser(ctx, containerID, env); err != nil {
		return "", "", "", err
	}

	outputDir := l.srv.runOutputDirOf(env["INSTANCE_ID"])
	return containerID, env["INSTANCE_ID"], outputDir, nil
}

func overlayHostAuth(ctx context.Context, env map[string]string, agentType *types.AgentType) {
	if !engine.HostAuthApplies(env) {
		return
	}
	engName := env["ENGINE"]
	if engName == "" {
		engName = agentType.Engine
	}
	eng, err := engine.Get(engName)
	if err != nil {
		return
	}
	for _, kv := range eng.AuthEnv(ctx) {
		if k, v, ok := strings.Cut(kv, "="); ok {
			env[k] = v
		}
	}
}

func personalLoginMount(env map[string]string) ([]types.ExtraMount, error) {
	vol := env[task.EnvPersonalLoginVolume]
	if vol == "" {
		return nil, nil
	}
	delete(env, task.EnvPersonalLoginVolume)
	pl := engine.PersonalLoginOf(env["ENGINE"])
	if pl == nil {
		return nil, apperr.Internal("task.errors.engine_without_personal_login", "engine", env["ENGINE"])
	}
	return []types.ExtraMount{{Source: vol, Target: pl.ConfigDir}}, nil
}

func (l *taskLauncher) OnExit(ctx context.Context, containerID string, cb func(int, string, string)) {
	l.srv.watcher.OnDie(containerID, func(exitCode int, stopReason string) {
		if l.srv.docker != nil {
			stopRunBrowsers(ctx, dockerRunBrowser{l.srv.docker}, containerID)
		}
		outDir, wtPath := l.collectRunOutputs(ctx, containerID)
		log.Printf("[task] %s", i18n.Log("api.launcher.log.container_exited",
			"id", containerID, "code", exitCode, "reason", stopReason, "dir", outDir))
		cb(exitCode, outDir, wtPath)
		l.reapAgentContainer(ctx, containerID)
	})
}

func (l *taskLauncher) reapAgentContainer(ctx context.Context, containerID string) {
	if l.srv.settingsStore != nil {
		if on, err := l.srv.settingsStore.AgentReapOnExit(ctx); err == nil && !on {
			return
		}
	}
	if err := l.srv.docker.ContainerRemove(ctx, containerID,
		container.RemoveOptions{Force: true}); err != nil {
		log.Printf("[task] %s", i18n.Log("api.launcher.log.reap_failed", "id", containerID, "err", err))
		return
	}
	log.Printf("[task] %s", i18n.Log("api.launcher.log.reaped", "id", containerID))
}

func (l *taskLauncher) collectRunOutputs(ctx context.Context, containerID string) (outDir, wtPath string) {
	info, err := l.srv.docker.ContainerInspect(ctx, containerID)
	if err != nil {
		log.Printf("[task] %s", i18n.Log("api.launcher.log.inspect_failed", "id", containerID, "err", err))
		return "", ""
	}
	if info.Config != nil {
		for k, v := range info.Config.Labels {
			if strings.HasPrefix(k, "thulu.workspace-worktree") {
				wtPath = v
				break
			}
		}
	}
	inst := containerInstanceID(info)
	if l.taskDeleted(ctx, inst) {
		log.Printf("[task] %s", i18n.Log("api.launcher.log.outputs_of_deleted_task", "id", containerID, "instance", inst))
		return "", wtPath
	}
	outDir = l.srv.runOutputDirOf(inst)
	if outDir == "" {
		log.Printf("[task] %s", i18n.Log("api.launcher.log.no_output_dir", "id", containerID, "instance", inst, "root", l.srv.runsDir))
		return "", wtPath
	}
	if err := types.RetrieveOutputs(ctx, l.srv.docker, containerID, "/workspace/runs/"+inst, outDir); err != nil {
		log.Printf("[task] %s", i18n.Log("api.launcher.log.copy_out_failed", "id", containerID, "err", err))
	}
	return outDir, wtPath
}

func (l *taskLauncher) taskDeleted(ctx context.Context, instanceID string) bool {
	taskID, ok := task.InstanceTaskID(instanceID)
	if !ok {
		return false
	}
	if _, gone := l.srv.tornDown.Load(taskID); gone {
		return true
	}
	if l.srv.taskStore == nil {
		return false
	}
	_, err := l.srv.taskStore.GetRow(ctx, taskID)
	return errors.Is(err, task.ErrNotFound)
}

func containerNameOf(names []string) string {
	if len(names) == 0 {
		return ""
	}
	return strings.TrimPrefix(names[0], "/")
}

func (l *taskLauncher) ContainerAlive(containerID string) bool {
	return l.srv.containerRunning(context.Background(), containerID)
}

func (l *taskLauncher) ScanExitedTaskAgents(ctx context.Context) ([]task.ExitedTaskAgent, error) {
	f := filters.NewArgs(
		filters.Arg("label", agent.LabelManaged+"=true"),
		filters.Arg("status", "exited"),
	)
	containers, err := l.srv.docker.ContainerList(ctx, container.ListOptions{All: true, Filters: f})
	if err != nil {
		return nil, err
	}
	out := make([]task.ExitedTaskAgent, 0, len(containers))
	for i := range containers {
		if dockerx.ForeignInstall(containers[i].Labels) {
			continue
		}
		instanceID := agentInstanceOf(containers[i].Labels, containers[i].Names)
		agentType := containers[i].Labels[agent.LabelType]
		shortID := shortContainerID(containers[i].ID)
		if l.srv.watcher != nil && l.srv.watcher.Watching(shortID) {
			continue
		}
		outDir := l.srv.runOutputDirOf(instanceID)
		if _, replayable := task.InstanceTaskID(instanceID); replayable && outDir != "" {
			if _, statErr := os.Stat(outDir); errors.Is(statErr, fs.ErrNotExist) {
				logx.Warn(types.RetrieveOutputs(ctx, l.srv.docker, containers[i].ID, "/workspace/runs/"+instanceID, outDir),
					"api.launcher.log.copy_out_exited", "id", shortID)
			}
		}
		exitCode := 0
		if info, err := l.srv.docker.ContainerInspect(ctx, containers[i].ID); err == nil && info.State != nil {
			exitCode = info.State.ExitCode
		}
		out = append(out, task.ExitedTaskAgent{
			ContainerID: shortID,
			InstanceID:  instanceID,
			AgentType:   agentType,
			OutputDir:   outDir,
			ExitCode:    exitCode,
			LaunchKind:  task.ParseLaunchKind(containers[i].Labels[task.LabelLaunchKind]),
		})
	}
	return out, nil
}

func agentInstanceOf(labels map[string]string, names []string) string {
	if inst := labels[agent.LabelInstance]; inst != "" {
		return inst
	}
	return containerNameOf(names)
}

func (l *taskLauncher) ScanLiveTaskAgents(ctx context.Context) ([]task.LiveTaskAgent, error) {
	if l.srv.docker == nil {
		return nil, task.ErrLiveScanUnsupported
	}
	f := filters.NewArgs(
		filters.Arg("label", agent.LabelManaged+"=true"),
		filters.Arg("status", "running"),
	)
	containers, err := l.srv.docker.ContainerList(ctx, container.ListOptions{Filters: f})
	if err != nil {
		return nil, err
	}
	out := make([]task.LiveTaskAgent, 0, len(containers))
	for i := range containers {
		c := &containers[i]
		if dockerx.ForeignInstall(c.Labels) {
			continue
		}
		instanceID := agentInstanceOf(c.Labels, c.Names)
		if _, ok := task.InstanceTaskID(instanceID); !ok {
			continue
		}
		live := task.LiveTaskAgent{ExitedTaskAgent: task.ExitedTaskAgent{
			ContainerID: shortContainerID(c.ID),
			InstanceID:  instanceID,
			AgentType:   c.Labels[agent.LabelType],
			OutputDir:   l.srv.runOutputDirOf(instanceID),
			LaunchKind:  task.ParseLaunchKind(c.Labels[task.LabelLaunchKind]),
		}}
		if info, err := l.srv.docker.ContainerInspect(ctx, c.ID); err == nil && info.State != nil {
			if started, perr := time.Parse(time.RFC3339Nano, info.State.StartedAt); perr == nil {
				live.StartedAt = started
			}
		}
		out = append(out, live)
	}
	return out, nil
}

func (l *taskLauncher) CancelExitWatch(containerID string) {
	if l.srv.watcher != nil {
		l.srv.watcher.Forget(containerID)
	}
}

const steerQueuePath = "/workspace/.steer/queue.jsonl"

//i18n:ignore shell script run in the agent container
const steerAppendScript = `d=$(dirname "$1"); mkdir -p "$d" || exit 1
i=0; until mkdir "$d/lock" 2>/dev/null; do i=$((i+1)); [ "$i" -gt 100 ] && exit 4; sleep 0.05; done
if [ -e "$d/closed" ]; then rmdir "$d/lock"; exit 3; fi
cat >> "$1"; s=$?; rmdir "$d/lock"; exit $s`

func (l *taskLauncher) SteerRun(ctx context.Context, runID string, payload []byte) error {
	create, err := l.srv.docker.ContainerExecCreate(ctx, runID, container.ExecOptions{
		AttachStdin:  true,
		AttachStderr: true,
		Cmd:          []string{"sh", "-c", steerAppendScript, "steer-append", steerQueuePath},
	})
	if err != nil {
		return apperr.Wrap(err, "api.launcher.errors.steer_exec_create")
	}
	attach, err := l.srv.docker.ContainerExecAttach(ctx, create.ID, container.ExecStartOptions{})
	if err != nil {
		return apperr.Wrap(err, "api.launcher.errors.steer_exec_attach")
	}
	defer attach.Close()
	if _, err := attach.Conn.Write(payload); err != nil {
		return apperr.Wrap(err, "api.launcher.errors.steer_write")
	}
	if cw, ok := attach.Conn.(interface{ CloseWrite() error }); ok {
		logx.Warn(cw.CloseWrite(), "api.launcher.log.steer_half_close")
	}
	if _, err := io.Copy(io.Discard, attach.Reader); err != nil && !errors.Is(err, io.EOF) {
		return apperr.Wrap(err, "api.launcher.errors.steer_drain")
	}
	if inspect, err := l.srv.docker.ContainerExecInspect(ctx, create.ID); err == nil && inspect.ExitCode != 0 {
		return apperr.New("api.launcher.errors.steer_exec_exited", "code", inspect.ExitCode)
	}
	return nil
}

func (l *taskLauncher) RunSteerable(ctx context.Context, runID string) bool {
	info, err := l.srv.docker.ContainerInspect(ctx, runID)
	if err != nil || info.Config == nil {
		return false
	}
	return slices.Contains(info.Config.Env, runner.SteerEnabledEnv+"=1")
}

func (l *taskLauncher) RunLogs(runID string) string {
	reader, err := l.srv.docker.ContainerLogs(context.Background(), runID, container.LogsOptions{
		ShowStdout: true,
		ShowStderr: true,
	})
	if err != nil {
		return ""
	}
	defer reader.Close()
	return dockerx.DemuxAll(reader)
}

func (l *taskLauncher) KillRun(ctx context.Context, runID string) error {
	timeout := 10
	return l.srv.docker.ContainerStop(ctx, runID, container.StopOptions{Timeout: &timeout})
}
