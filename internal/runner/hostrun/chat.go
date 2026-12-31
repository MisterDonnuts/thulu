package hostrun

import (
	"context"
	"io"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/runner"
)

const chatInputEnv = "CHAT_INPUT_FILE"

const chatIdleSweep = 30 * 24 * time.Hour

var unsafeName = regexp.MustCompile(`[^A-Za-z0-9_-]+`)

func (c *Config) chatsDir() string { return filepath.Join(c.WorkDir, "chats") }

func (c *Config) chatRoot(chatID string) string {
	name := unsafeName.ReplaceAllString(chatID, "_")
	if name == "" {
		name = "_"
	}
	return filepath.Join(c.chatsDir(), name)
}

func chatLockKey(root string) string { return "chat:" + filepath.Base(root) }

func (j *job) prepareChat(ctx context.Context) error {
	j.unlock = j.r.lockRepo(chatLockKey(j.root))
	j.r.killChatLeftovers(ctx, j.root)
	if err := os.MkdirAll(j.root, 0o700); err != nil {
		return apperr.Wrap(err, "hostrun.errors.run_dir", "path", j.root)
	}
	touch(j.root)
	_, statErr := os.Stat(filepath.Join(j.root, "ro"))
	for _, dir := range []string{"projects", "ro"} {
		if err := os.RemoveAll(filepath.Join(j.root, dir)); err != nil {
			return apperr.Wrap(err, "hostrun.errors.run_dir", "path", j.root)
		}
	}
	if statErr == nil {
		j.pruneProjectMirrors(ctx)
	}
	return nil
}

func (j *job) pruneProjectMirrors(ctx context.Context) {
	for i := range j.spec.Projects {
		p := &j.spec.Projects[i]
		if p.FromDaemon() {
			continue
		}
		repo := j.r.cfg.mirrorDir(p.ID)
		if _, err := os.Stat(repo); err != nil {
			continue
		}
		unlock := j.r.lockRepo(p.ID)
		if _, err := git(ctx, repo, "worktree", "prune"); err != nil {
			logx.Warn(err, "hostrun.log.prune_failed", "repo", repo)
		}
		unlock()
	}
}

func (j *job) chatInputPath() string { return filepath.Join(j.root, "tmp", j.spec.ID+".message") }

func (j *job) turnOutputPath() string {
	return filepath.Join(j.root, "runs", j.spec.InstanceID, runner.ChatTurnOutput)
}

func (j *job) writeChatInput() error {
	if err := os.WriteFile(j.chatInputPath(), []byte(j.spec.Stdin), 0o600); err != nil {
		return apperr.Wrap(err, "hostrun.errors.run_dir", "path", j.root)
	}
	return nil
}

func (j *job) runTurn(ctx context.Context, ship io.Writer) (int, error) {
	f, err := os.OpenFile(j.turnOutputPath(), os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return runner.ExitLost, apperr.Wrap(err, "hostrun.errors.run_dir", "path", j.root)
	}
	defer logx.Close(f, j.turnOutputPath())
	var stdout io.Writer = f
	if j.spec.StreamStdout {
		live := newStdoutShipper(context.WithoutCancel(ctx), j.r.client, j.spec.ID)
		defer func() { live.close(ctx.Err() != nil) }()
		stdout = io.MultiWriter(f, live)
	}
	return j.run(ctx, stdout, ship)
}

func (j *job) cleanupChat() {
	if j.unlock == nil {
		return
	}
	defer j.unlock()
	touch(j.root)
	if len(j.survivors) > 0 {
		return
	}
	for _, name := range []string{"projects", "ro", "runs", "output"} {
		p := filepath.Join(j.root, name)
		logx.Warn(os.RemoveAll(p), "hostrun.log.remove_failed", "path", p)
	}
	emptyDir(filepath.Join(j.root, "tmp"))
	if resolved, err := filepath.EvalSymlinks(j.root); err == nil {
		removeClaudeTmp(resolved)
	}
}

func emptyDir(dir string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		p := filepath.Join(dir, e.Name())
		logx.Warn(os.RemoveAll(p), "hostrun.log.remove_failed", "path", p)
	}
}

func touch(path string) {
	now := time.Now()
	logx.Warn(os.Chtimes(path, now, now), "hostrun.log.touch_failed", "path", path)
}

func (r *Runner) sweepChats(now time.Time) {
	entries, err := os.ReadDir(r.cfg.chatsDir())
	if err != nil {
		return
	}
	for _, e := range entries {
		info, err := e.Info()
		if err != nil || !e.IsDir() || now.Sub(info.ModTime()) < chatIdleSweep {
			continue
		}
		root := filepath.Join(r.cfg.chatsDir(), e.Name())
		unlock, ok := r.tryLockRepo(chatLockKey(root))
		if !ok {
			continue
		}
		removeSession(root)
		if err := os.RemoveAll(root); err != nil {
			logx.Warn(err, "hostrun.log.remove_failed", "path", root)
		} else {
			log.Printf("[runner] %s", i18n.Log("hostrun.log.chat_swept", "chat", e.Name()))
			r.repoLocks.Delete(chatLockKey(root))
		}
		unlock()
	}
}
