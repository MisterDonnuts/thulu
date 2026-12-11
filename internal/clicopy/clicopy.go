package clicopy

import (
	"bytes"
	"context"
	"debug/buildinfo"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/fsx"
	"github.com/MisterDonnuts/thulu/internal/safepath"
)

var Names = []string{"thulu", "octopus"}

// A copy that sees it prints its version and nothing else, so two copies never probe each other in
// turn.
const ProbeEnv = "OCTOPUS_VERSION_PROBE"

const moduleOwner = "github.com/MisterDonnuts/"

// Reads the Go build info: another tool may be called octopus too.
func IsThulu(path string) bool {
	bi, err := buildinfo.ReadFile(path)
	if err != nil {
		return false
	}
	name, ok := strings.CutPrefix(bi.Main.Path, moduleOwner)
	return ok && slices.Contains(Names, name)
}

const versionTimeout = 5 * time.Second

func Version(ctx context.Context, path string) string {
	ctx, cancel := context.WithTimeout(ctx, versionTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "version")
	cmd.Env = append(os.Environ(), ProbeEnv+"=1")
	var out bytes.Buffer
	cmd.Stdout = &out
	if err := cmd.Run(); err != nil {
		return ""
	}
	line, _, _ := strings.Cut(strings.TrimSpace(out.String()), "\n")
	return strings.TrimSpace(line)
}

type Copy struct {
	Path     string
	Resolved string
	Version  string
}

func Resolve(path string) string {
	if abs, err := filepath.Abs(path); err == nil {
		path = abs
	}
	if r, err := filepath.EvalSymlinks(path); err == nil {
		return r
	}
	return path
}

// Written next to dst and renamed over it: the new inode lets a running process keep the old file,
// and macOS does not kill the new one for a code signature cached on the old inode, as it does
// after a cp over a signed binary.
func Replace(src, dst string) error {
	resolved := Resolve(src)
	body, err := safepath.ReadFile(filepath.Dir(resolved), filepath.Base(resolved))
	if err != nil {
		return apperr.Wrap(err, "clicopy.errors.read", "path", src)
	}
	if err := fsx.WriteFile(dst, body, 0o755); err != nil {
		return apperr.Wrap(err, "clicopy.errors.write", "path", dst)
	}
	return nil
}

func NoPermission(err error) bool {
	return errors.Is(err, fs.ErrPermission) || errors.Is(err, syscall.EROFS)
}

func ManualCommand(src, dst string) string {
	tmp := quote(dst + ".new")
	script := "cp " + quote(src) + " " + tmp + " && chmod 755 " + tmp + " && mv -f " + tmp + " " + quote(dst) //i18n:ignore a shell command
	return "sudo sh -c " + quote(script)
}

func quote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}
