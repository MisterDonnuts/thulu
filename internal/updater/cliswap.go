package updater

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/clicopy"
	"github.com/MisterDonnuts/thulu/internal/release"
	"github.com/MisterDonnuts/thulu/internal/runner/service"
	"github.com/MisterDonnuts/thulu/internal/semver"
)

const InvokedCLIEnv = "OCTOPUS_UPDATE_INVOKED_CLI"

type CLIOps struct {
	Executable    func() (string, error)
	PathList      func() string
	IsThulu       func(path string) bool
	Version       func(ctx context.Context, path string) string
	Replace       func(src, dst string) error
	ServiceBinary func(ctx context.Context) (string, bool)
}

func defaultCLIOps() *CLIOps {
	return &CLIOps{
		Executable: os.Executable,
		PathList:   func() string { return os.Getenv("PATH") },
		IsThulu:    clicopy.IsThulu,
		Version:    clicopy.Version,
		Replace:    clicopy.Replace,
		ServiceBinary: func(ctx context.Context) (string, bool) {
			def, ok, err := service.Installed(ctx)
			if err != nil || !ok || def.Binary == "" {
				return "", false
			}
			return def.Binary, true
		},
	}
}

func (u *updateRun) cliOps() *CLIOps {
	if u.deps.CLI != nil {
		return u.deps.CLI
	}
	return defaultCLIOps()
}

func (u *updateRun) syncAfterDelegate(ctx context.Context, m *release.Manifest) {
	if semver.Newer(u.selfVersion(), m.Version) {
		u.syncCLI(ctx, m, u.delegatedBin)
	}
}

func (u *updateRun) syncCLI(ctx context.Context, m *release.Manifest, src string) {
	if !u.opts.SyncCLI {
		return
	}
	ops := u.cliOps()
	if src == "" {
		var err error
		if src, err = u.cliSource(ctx, ops, m); err != nil {
			u.say("updater.cli.cli_fetch_failed", "version", m.Version, "err", apperr.Text(err))
			return
		}
	}
	srcResolved := clicopy.Resolve(src)
	fetched := filepath.Join(u.in.Root, binDir) + string(filepath.Separator)
	replaced := map[string]bool{}
	for _, c := range u.cliCandidates(ops) {
		if c.Resolved == srcResolved || strings.HasPrefix(c.Resolved, fetched) {
			continue
		}
		v := ops.Version(ctx, c.Resolved)
		switch v {
		case m.Version:
			continue
		case "dev":
			u.say("updater.cli.cli_dev_left", "path", c.Path)
			continue
		}
		if err := ops.Replace(src, c.Resolved); err != nil {
			if clicopy.NoPermission(err) {
				u.say("updater.cli.cli_blocked", "path", c.Path, "from", orUnknown(v), "to", m.Version,
					"dir", filepath.Dir(c.Resolved), "command", clicopy.ManualCommand(src, c.Resolved))
			} else {
				u.say("updater.cli.cli_replace_failed", "path", c.Path, "err", apperr.Text(err),
					"command", clicopy.ManualCommand(src, c.Resolved))
			}
			continue
		}
		replaced[c.Resolved] = true
		u.say("updater.cli.cli_replaced", "path", c.Path, "from", orUnknown(v), "to", m.Version)
	}
	u.checkRunnerService(ctx, ops, m, replaced)
}

func (u *updateRun) cliSource(ctx context.Context, ops *CLIOps, m *release.Manifest) (string, error) {
	if u.selfVersion() == m.Version {
		return ops.Executable()
	}
	platform := runtime.GOOS + "_" + runtime.GOARCH
	art, ok := m.Binaries[platform]
	if !ok {
		return "", apperr.NotFound("updater.errors.no_cli_for_platform", "version", m.Version, "platform", platform)
	}
	src, err := u.source()
	if err != nil {
		return "", err
	}
	return fetchBinary(ctx, src, u.in.Root, m.Version, art)
}

func (u *updateRun) cliCandidates(ops *CLIOps) []clicopy.Copy {
	var out []clicopy.Copy
	seen := map[string]bool{}
	add := func(path string) {
		r := clicopy.Resolve(path)
		if path == "" || seen[r] || !ops.IsThulu(r) {
			return
		}
		seen[r] = true
		out = append(out, clicopy.Copy{Path: path, Resolved: r})
	}
	invoked := strings.TrimSpace(os.Getenv(InvokedCLIEnv))
	if invoked == "" && !u.opts.Delegated {
		if exe, err := ops.Executable(); err == nil {
			invoked = exe
		}
	}
	add(invoked)
	for _, dir := range filepath.SplitList(ops.PathList()) {
		if dir == "" || !filepath.IsAbs(dir) {
			continue
		}
		for _, name := range clicopy.Names {
			p := filepath.Join(dir, name)
			if info, err := os.Stat(p); err == nil && !info.IsDir() {
				add(p)
			}
		}
	}
	return out
}

func (u *updateRun) checkRunnerService(ctx context.Context, ops *CLIOps, m *release.Manifest, replaced map[string]bool) {
	bin, ok := ops.ServiceBinary(ctx)
	if !ok {
		return
	}
	r := clicopy.Resolve(bin)
	if replaced[r] {
		u.say("updater.cli.runner_restart", "path", bin, "version", m.Version, "command", "thulu runner service restart") //i18n:ignore a command
		return
	}
	if !ops.IsThulu(r) {
		return
	}
	if v := ops.Version(ctx, r); v != m.Version && v != "dev" {
		u.say("updater.cli.runner_outdated", "path", bin, "version", orUnknown(v), "target", m.Version,
			"command", "thulu runner service install") //i18n:ignore a command
	}
}
