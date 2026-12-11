package api

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/chatruntime"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/runner"
	"github.com/MisterDonnuts/thulu/internal/task"
	"github.com/MisterDonnuts/thulu/internal/types"
)

func (l *runnerLauncher) CheckRunner(ctx context.Context, workspaceID, runnerID string) error {
	_, err := l.liveRunner(ctx, workspaceID, runnerID)
	return err
}

// Each turn has its own job id and outputs folder, so a turn that fails before writing never hands
// back the previous answer.
func (l *runnerLauncher) RunTurn(ctx context.Context, turn chatruntime.MachineTurn) (chatruntime.ExecOutput, error) {
	if err := machineEngine(turn.Env); err != nil {
		return chatruntime.ExecOutput{}, err
	}
	r, err := l.liveRunner(ctx, turn.WorkspaceID, turn.RunnerID)
	if err != nil {
		return chatruntime.ExecOutput{}, err
	}
	projects, err := l.chatProjects(ctx, turn)
	if err != nil {
		return chatruntime.ExecOutput{}, err
	}
	id := runner.NewJobID()
	stage := string(types.StageChat)
	job := &runner.Job{
		ID: id, RunnerID: turn.RunnerID, WorkspaceID: turn.WorkspaceID, TaskID: turn.TaskID, InstanceID: id,
		AgentName: turn.AgentName, AgentType: turn.AgentType, Engine: turn.Env["ENGINE"], Stage: stage,
		LaunchKind: runner.LaunchKindChatTurn,
		Spec: runner.JobSpec{
			InstanceID: id, TaskID: turn.TaskID, Stage: stage, AgentName: turn.AgentName,
			LaunchKind: runner.LaunchKindChatTurn, ReadOnly: true, Env: copyEnv(turn.Env), Projects: projects,
			ChatID: turn.ChatID, Stdin: turn.Stdin, DeadlineSeconds: turnDeadlineSeconds(ctx),
		},
	}
	var stream *turnStream
	if turn.Stdout != nil {
		stream = &turnStream{w: turn.Stdout}
		job.Spec.StreamStdout = true
	}
	// Registered before the job exists, so settle can never reap it unseen. Buffered: a turn whose
	// waiter gave up still ends here.
	ended := make(chan chatruntime.ExecOutput, 1)
	l.mu.Lock()
	l.callbacks[id] = func(code int, _, _ string) { ended <- l.collectTurn(job, code) }
	if stream != nil {
		if l.streams == nil {
			l.streams = map[string]*turnStream{}
		}
		l.streams[id] = stream
	}
	l.mu.Unlock()
	defer func() {
		l.mu.Lock()
		delete(l.streams, id)
		l.mu.Unlock()
	}()
	if err := l.enqueue(ctx, r, job); err != nil {
		l.mu.Lock()
		delete(l.callbacks, id)
		l.mu.Unlock()
		return chatruntime.ExecOutput{}, err
	}
	select {
	case out := <-ended:
		stream.finish(out.Stdout)
		return out, nil
	case <-ctx.Done():
		logx.Warn(l.store.RequestCancel(context.WithoutCancel(ctx), id), "api.runners.log.turn_cancel_failed", "job", id)
		// The machine hears the cancel within a heartbeat, stops the engine and still sends what it
		// printed. Waiting keeps the engine's session id (its first line), so a stopped turn does
		// not leave the next one without context.
		var out chatruntime.ExecOutput
		select {
		case out = <-ended:
		case <-time.After(turnStopWait):
		}
		stream.finish(out.Stdout)
		return out, apperr.Unavailable("api.runners.errors.turn_unfinished", "runner", r.Name)
	}
}

// Must cover a chat turn's heartbeat (runner.ChatTurnHeartbeat), the engine's exit and the upload.
var turnStopWait = 10 * time.Second

// A chunk that does not continue where the last ended stops the live feed; finish then writes the
// rest from the outputs, so the writer gets every byte once and in order.
type turnStream struct {
	mu     sync.Mutex
	w      io.Writer
	n      int64
	broken bool
	closed bool
}

func (s *turnStream) write(offset int64, chunk []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.broken {
		return
	}
	if offset != s.n {
		s.broken = true
		return
	}
	if _, err := s.w.Write(chunk); err != nil {
		s.broken = true
		return
	}
	s.n += int64(len(chunk))
}

// With nothing live it writes nothing: the runtime then reads ExecOutput.Stdout itself.
func (s *turnStream) finish(stdout []byte) {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return
	}
	s.closed = true
	if s.n > 0 && s.n < int64(len(stdout)) {
		if _, err := s.w.Write(stdout[s.n:]); err != nil {
			s.broken = true
		}
	}
}

func (l *runnerLauncher) turnStdout(jobID string, offset int64, chunk []byte) {
	l.mu.Lock()
	s := l.streams[jobID]
	l.mu.Unlock()
	if s != nil && len(chunk) > 0 {
		s.write(offset, chunk)
	}
}

func (l *runnerLauncher) chatProjects(ctx context.Context, turn chatruntime.MachineTurn) ([]runner.JobProject, error) {
	if turn.TaskID == "" || l.task == nil {
		return nil, nil
	}
	t, err := l.task(ctx, turn.TaskID)
	if errors.Is(err, task.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return l.runnerFor(ctx, t, turn.RunnerID, true)
}

func (l *runnerLauncher) collectTurn(j *runner.Job, code int) chatruntime.ExecOutput {
	out := chatruntime.ExecOutput{ExitCode: code}
	out.Stderr, _ = readTurnFile(l.logPath(j))
	if dir := runOutputDir(l.runsDir, j.InstanceID); dir != "" {
		var arrived bool
		out.Stdout, arrived = readTurnFile(filepath.Join(dir, runner.ChatTurnOutput))
		// The machine reports its engine's exit even when the outputs never got here; taken as a
		// success, the turn would answer nothing and lose the engine's session.
		if code == 0 && !arrived {
			out.ExitCode = runner.ExitLost
			out.Stderr = append(out.Stderr, i18n.Log("api.runners.log.turn_output_missing")+"\n"...)
		}
	}
	l.dropTurn(j)
	return out
}

func readTurnFile(path string) ([]byte, bool) {
	if path == "" {
		return nil, false
	}
	b, err := os.ReadFile(filepath.Clean(path))
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		logx.Warn(err, "api.runners.log.turn_read_failed", "path", path)
	}
	return b, err == nil
}

func (l *runnerLauncher) dropTurn(j *runner.Job) {
	if dir := runOutputDir(l.runsDir, j.InstanceID); dir != "" {
		logx.Warn(os.RemoveAll(dir), "api.runners.log.turn_cleanup_failed", "path", dir)
	}
	if p := l.logPath(j); p != "" {
		if err := os.Remove(p); err != nil && !errors.Is(err, fs.ErrNotExist) {
			logx.Warn(err, "api.runners.log.turn_cleanup_failed", "path", p)
		}
	}
}

func turnDeadlineSeconds(ctx context.Context) int {
	dl, ok := ctx.Deadline()
	if !ok {
		return 0
	}
	return max(int((time.Until(dl)+time.Second-1)/time.Second), 1)
}
