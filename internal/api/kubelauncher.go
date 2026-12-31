//go:build !foss

package api

import (
	"context"
	"fmt"
	"io"
	"log"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/ee/kuberuntime"
	"github.com/MisterDonnuts/thulu/internal/agent"
	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/browserrun"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/sandbox"
	"github.com/MisterDonnuts/thulu/internal/task"
	"github.com/MisterDonnuts/thulu/internal/types"
	"github.com/MisterDonnuts/thulu/internal/usage"
)

type kubeLauncher struct {
	rt         *kuberuntime.Runtime
	runsDir    string
	agents     types.WorkspaceAgents
	gitBaseURL string
	baseCtx    context.Context

	logSink func(ctx context.Context, a *agent.Agent, fullLogs string)

	runDeadline func(workspaceID string) time.Duration

	mu    sync.Mutex
	byPod map[string]podRec
	ended map[string]time.Time
}

const endedRunTTL = 6 * time.Hour

type podRec struct {
	namespace string
	outputDir string
	agentName string
	agentType string
	engine    string
	taskID    string
	projectID string
	stage     string
	startedAt time.Time
	watched   bool
}

var (
	_ task.AgentLauncher  = (*kubeLauncher)(nil)
	_ task.LiveRunScanner = (*kubeLauncher)(nil)
)

func (s *Server) kubeAgentLauncher(ctx context.Context, kube *kuberuntime.Runtime) task.AgentLauncher {
	kl := newKubeLauncher(ctx, kube, s.runsDir,
		os.Getenv("OCTOPUS_GIT_BASE_URL"), serverAgents{s})
	kl.runDeadline = s.runDeadline
	if s.usageStore != nil {
		collector := usage.NewCollector(nil, s.usageStore, s.usageStore.DataDir())
		kl.WithLogSink(collector.RecordRun)
	}
	return kl
}

func newKubeLauncher(baseCtx context.Context, rt *kuberuntime.Runtime,
	runsDir, gitBaseURL string, agents types.WorkspaceAgents,
) *kubeLauncher {
	return &kubeLauncher{
		rt:         rt,
		runsDir:    runsDir,
		agents:     agents,
		gitBaseURL: strings.TrimRight(gitBaseURL, "/"),
		baseCtx:    baseCtx,
		byPod:      map[string]podRec{},
		ended:      map[string]time.Time{},
	}
}

func (l *kubeLauncher) worktreeMounts(t *task.Task, worktreePaths map[string]string, readOnly bool, taskKey string) []kuberuntime.WorktreeMount {
	if l.gitBaseURL == "" || len(worktreePaths) == 0 {
		return nil
	}
	credEnv := ""
	if taskKey != "" {
		credEnv = gitAuthEnvVar
	}
	out := make([]kuberuntime.WorktreeMount, 0, len(worktreePaths))
	for name, path := range worktreePaths {
		out = append(out, kuberuntime.WorktreeMount{
			Name:          name,
			CloneURL:      fmt.Sprintf("%s/%s/%s", l.gitBaseURL, t.ID, name),
			Branch:        t.BranchAt(path),
			ReadOnly:      readOnly,
			CredentialEnv: credEnv,
		})
	}
	return out
}

const gitAuthEnvVar = "OCTOPUS_API_KEY"

func (l *kubeLauncher) FindAgentType(workspaceID, name string) *types.AgentType {
	if l.agents == nil {
		return nil
	}
	return types.FindAgent(l.agents.For(workspaceID), name)
}

func (l *kubeLauncher) LaunchForStage(
	ctx context.Context,
	t *task.Task,
	stage task.Stage,
	agentType *types.AgentType,
	env map[string]string,
	worktreePaths map[string]string,
	_ map[string]string,
	workspaceReadOnly bool,
) (containerID, instanceID, outputDir string, err error) {
	if env == nil {
		env = map[string]string{}
	}
	env["STAGE"] = string(stage)
	if env[task.EnvPersonalLoginVolume] != "" {
		return "", "", "", apperr.Precondition("api.engine_logins.errors.unavailable")
	}
	instanceID = env["INSTANCE_ID"]
	if instanceID == "" {
		return "", "", "", apperr.Invalid("api.launcher.errors.missing_instance_id")
	}

	image := strings.TrimSpace(agentType.Image)
	if image == "" && agentType.Dir != "" {
		if spec, _, perr := types.ParseComposeSpec(agentType.Dir); perr == nil {
			image = spec.Image
		}
	}

	if err = l.rt.EnsureTenantNamespace(ctx, t.WorkspaceID); err != nil {
		return "", "", "", apperr.Wrap(err, "api.launcher.errors.ensure_namespace")
	}

	var worktreePVC string
	if len(worktreePaths) > 0 {
		worktreePVC = sandbox.WorktreePVCName(t.SandboxRootID())
	}

	podName, err := l.rt.LaunchPod(ctx, kuberuntime.LaunchSpec{
		WorkspaceID: t.WorkspaceID,
		TaskID:      t.ID,
		Stage:       string(stage),
		InstanceID:  instanceID,
		Image:       image,
		Engine:      env["ENGINE"],
		Env:         env,
		Annotations: map[string]string{
			kuberuntime.AnnotationInstanceID: instanceID,
			kuberuntime.AnnotationAgentType:  agentType.Name,
			kuberuntime.AnnotationLaunchKind: env[task.EnvLaunchKind],
		},
		WorktreePVC:           worktreePVC,
		WorktreeOwnerID:       t.SandboxRootID(),
		Worktrees:             l.worktreeMounts(t, worktreePaths, workspaceReadOnly, env["OCTOPUS_API_KEY"]),
		ActiveDeadlineSeconds: l.podDeadline(t.WorkspaceID),
		Browser:               browserrun.Startable(env),
	})
	if kuberuntime.IsQuotaFull(err) {
		return "", "", "", task.NoCapacity(err)
	}
	if err != nil {
		return "", "", "", err
	}

	outputDir = runOutputDir(l.runsDir, instanceID)
	projectID := ""
	if len(t.ProjectIDs) > 0 {
		projectID = t.ProjectIDs[0]
	}
	l.mu.Lock()
	l.byPod[podName] = podRec{
		namespace: l.rt.NamespaceFor(t.WorkspaceID),
		outputDir: outputDir,
		agentName: agentType.Name,
		agentType: agentType.Type,
		engine:    agentType.Engine,
		taskID:    t.ID,
		projectID: projectID,
		stage:     string(stage),
		startedAt: time.Now(),
	}
	l.mu.Unlock()
	return podName, instanceID, outputDir, nil
}

func (l *kubeLauncher) WithLogSink(sink func(ctx context.Context, a *agent.Agent, fullLogs string)) *kubeLauncher {
	l.logSink = sink
	return l
}

func (l *kubeLauncher) OnExit(ctx context.Context, containerID string, cb func(exitCode int, outputDir, worktreePath string)) {
	rec, ok := l.recOf(ctx, containerID)
	if !ok {
		return
	}
	l.markWatched(containerID)
	//nolint:contextcheck // the watch must outlive the launch that registered it
	l.rt.WatchExit(l.baseCtx, containerID, rec.namespace, func(code int) {
		cb(code, rec.outputDir, "")
		l.captureLogs(l.baseCtx, containerID, rec)
		if err := l.rt.DeletePod(context.Background(), containerID, rec.namespace); err != nil {
			log.Printf("[kubelauncher] %s", i18n.Log("api.launcher.log.delete_pod_failed",
				"namespace", rec.namespace, "pod", containerID, "err", err))
		}
		l.forget(containerID)
	})
}

func (l *kubeLauncher) captureLogs(ctx context.Context, containerID string, rec podRec) {
	if l.logSink == nil {
		return
	}
	reader, err := l.rt.PodLogs(ctx, containerID, rec.namespace, false)
	if err != nil {
		log.Printf("[kubelauncher] %s", i18n.Log("api.launcher.log.read_logs_failed", "namespace", rec.namespace, "pod", containerID, "err", err))
		return
	}
	defer reader.Close()
	data, err := io.ReadAll(reader)
	if err != nil {
		log.Printf("[kubelauncher] %s", i18n.Log("api.launcher.log.drain_logs_failed", "namespace", rec.namespace, "pod", containerID, "err", err))
		return
	}
	l.logSink(ctx, &agent.Agent{
		ID:        containerID,
		Name:      rec.agentName,
		Type:      rec.agentType,
		Engine:    rec.engine,
		TaskID:    rec.taskID,
		ProjectID: rec.projectID,
		Stage:     rec.stage,
		StartedAt: rec.startedAt,
		OutputDir: rec.outputDir,
	}, string(data))
}

func (l *kubeLauncher) ContainerAlive(containerID string) bool {
	if l.knownEnded(containerID) {
		return false
	}
	ctx := context.Background()
	rec, ok := l.lookup(containerID)
	if !ok {
		if l.rt == nil {
			return false
		}
		p, found, gone := l.rt.FindPodOrGone(ctx, containerID)
		if found && p.Running {
			l.adopt(&p)
			return true
		}
		if gone || found {
			l.markEnded(containerID)
		}
		return false
	}
	alive, ended := l.rt.PodEnded(ctx, containerID, rec.namespace)
	if ended {
		l.markEnded(containerID)
	}
	return alive
}

func (l *kubeLauncher) knownEnded(podName string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	at, ok := l.ended[podName]
	if ok && time.Since(at) > endedRunTTL {
		delete(l.ended, podName)
		return false
	}
	return ok
}

func (l *kubeLauncher) markEnded(podName string) {
	now := time.Now()
	l.mu.Lock()
	defer l.mu.Unlock()
	for name, at := range l.ended {
		if now.Sub(at) > endedRunTTL {
			delete(l.ended, name)
		}
	}
	l.ended[podName] = now
}

func (l *kubeLauncher) ScanLiveTaskAgents(ctx context.Context) ([]task.LiveTaskAgent, error) {
	pods, err := l.rt.ListPodsAll(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]task.LiveTaskAgent, 0, len(pods))
	for i := range pods {
		p := &pods[i]
		if !p.Running || p.Stage == kubeChatStage {
			continue
		}
		if _, ok := task.InstanceTaskID(p.InstanceID); !ok {
			continue
		}
		rec := l.adopt(p)
		out = append(out, task.LiveTaskAgent{
			ExitedTaskAgent: task.ExitedTaskAgent{
				ContainerID: p.Name,
				InstanceID:  p.InstanceID,
				AgentType:   p.AgentType,
				OutputDir:   rec.outputDir,
				LaunchKind:  task.ParseLaunchKind(p.LaunchKind),
			},
			StartedAt: p.StartedAt,
		})
	}
	return out, nil
}

const kubeChatStage = "chat"

func (l *kubeLauncher) recOf(ctx context.Context, podName string) (podRec, bool) {
	if rec, ok := l.lookup(podName); ok {
		return rec, true
	}
	if l.rt == nil {
		return podRec{}, false
	}
	p, ok := l.rt.FindPod(ctx, podName)
	if !ok || !p.Running {
		return podRec{}, false
	}
	return l.adopt(&p), true
}

func (l *kubeLauncher) adopt(p *kuberuntime.RunningPod) podRec {
	l.mu.Lock()
	defer l.mu.Unlock()
	if rec, ok := l.byPod[p.Name]; ok {
		return rec
	}
	taskID, ok := task.InstanceTaskID(p.InstanceID)
	if !ok {
		taskID = p.TaskID
	}
	rec := podRec{
		namespace: p.Namespace,
		outputDir: runOutputDir(l.runsDir, p.InstanceID),
		agentName: p.AgentType,
		taskID:    taskID,
		stage:     p.Stage,
		startedAt: p.StartedAt,
	}
	l.byPod[p.Name] = rec
	return rec
}

func (l *kubeLauncher) ScanExitedTaskAgents(ctx context.Context) ([]task.ExitedTaskAgent, error) {
	exited, err := l.rt.ListExitedAll(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]task.ExitedTaskAgent, 0, len(exited))
	for _, e := range exited {
		if rec, ok := l.lookup(e.Name); ok && rec.watched {
			continue
		}
		outputDir := runOutputDir(l.runsDir, e.InstanceID)
		out = append(out, task.ExitedTaskAgent{
			ContainerID: e.Name,
			InstanceID:  e.InstanceID,
			AgentType:   e.AgentType,
			OutputDir:   outputDir,
			ExitCode:    e.ExitCode,
			LaunchKind:  task.ParseLaunchKind(e.LaunchKind),
		})
	}
	return out, nil
}

func (l *kubeLauncher) lookup(podName string) (podRec, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	rec, ok := l.byPod[podName]
	return rec, ok
}

func (l *kubeLauncher) markWatched(podName string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if rec, ok := l.byPod[podName]; ok {
		rec.watched = true
		l.byPod[podName] = rec
	}
}

func (l *kubeLauncher) forget(podName string) {
	l.mu.Lock()
	delete(l.byPod, podName)
	l.mu.Unlock()
}

func (l *kubeLauncher) RunLogs(runID string) string {
	rec, ok := l.recOf(context.Background(), runID)
	if !ok {
		return ""
	}
	reader, err := l.rt.PodLogs(context.Background(), runID, rec.namespace, false)
	if err != nil {
		return ""
	}
	defer reader.Close()
	data, err := io.ReadAll(reader)
	if err != nil {
		return ""
	}
	return string(data)
}

func (l *kubeLauncher) podDeadline(workspaceID string) int64 {
	if l.runDeadline == nil {
		return 0
	}
	return podDeadlineSeconds(l.runDeadline(workspaceID))
}

func (l *kubeLauncher) KillRun(ctx context.Context, runID string) error {
	rec, ok := l.recOf(ctx, runID)
	if !ok {
		return apperr.NotFound("api.launcher.errors.run_not_tracked", "run", runID)
	}
	return l.rt.DeletePod(ctx, runID, rec.namespace)
}
