package hostrun

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/safepath"
)

type Policy struct {
	BypassDisabled bool
	BypassSource   string
	DeniedMCP      []string
	AllowedMCP     []string
	// An allowedMcpServers list, even an empty one, blocks every server outside it.
	AllowList  bool
	Sources    []string
	allowOther bool
}

var managedSettingsDir = func() string {
	switch runtime.GOOS {
	case "darwin":
		return "/Library/Application Support/ClaudeCode" //i18n:ignore a system path
	case "linux":
		return "/etc/claude-code"
	}
	return ""
}

var managedPlists = func() []string {
	if runtime.GOOS != "darwin" {
		return nil
	}
	const dir, file = "/Library/Managed Preferences", "com.anthropic.claudecode.plist" //i18n:ignore system paths
	out := []string{filepath.Join(dir, file)}
	if u := os.Getenv("USER"); u != "" {
		out = append(out, filepath.Join(dir, u, file))
	}
	return out
}

var readPlist = func(ctx context.Context, body []byte) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "plutil", "-convert", "json", "-o", "-", "-")
	cmd.Stdin = bytes.NewReader(body)
	return cmd.Output()
}

var userSettingsPath = func() string {
	if dir := strings.TrimSpace(os.Getenv("CLAUDE_CONFIG_DIR")); dir != "" {
		return filepath.Join(dir, "settings.json")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".claude", "settings.json")
}

type settingsDoc struct {
	Permissions struct {
		DisableBypass string `json:"disableBypassPermissionsMode"`
	} `json:"permissions"`
	Denied  []mcpRule  `json:"deniedMcpServers"`
	Allowed *[]mcpRule `json:"allowedMcpServers"`
}

type mcpRule struct {
	ServerName string `json:"serverName"`
}

type policySource struct {
	path   string
	body   []byte
	broken bool
}

// A source that exists but cannot be read counts as bypass disabled, as claude treats it.
func ReadPolicy(ctx context.Context, userSettings bool) Policy {
	var p Policy
	for _, src := range policySources(ctx, userSettings) {
		var doc settingsDoc
		if !src.broken && json.Unmarshal(src.body, &doc) != nil {
			src.broken = true
		}
		p.Sources = append(p.Sources, src.path)
		if (src.broken || doc.Permissions.DisableBypass == "disable") && !p.BypassDisabled {
			p.BypassDisabled, p.BypassSource = true, src.path
		}
		if !src.broken {
			p.add(doc)
		}
	}
	return p
}

func policySources(ctx context.Context, userSettings bool) []policySource {
	var paths []string
	if dir := managedSettingsDir(); dir != "" {
		paths = append(paths, filepath.Join(dir, "managed-settings.json"))
		if dropins, err := filepath.Glob(filepath.Join(dir, "managed-settings.d", "*.json")); err == nil {
			sort.Strings(dropins)
			paths = append(paths, dropins...)
		}
	}
	var out []policySource
	for _, path := range paths {
		if src, ok := readSource(path); ok {
			out = append(out, src)
		}
	}
	for _, path := range managedPlists() {
		src, ok := readSource(path)
		if !ok {
			continue
		}
		if !src.broken {
			body, err := readPlist(ctx, src.body)
			src.body, src.broken = body, err != nil
		}
		out = append(out, src)
	}
	if userSettings {
		if path := userSettingsPath(); path != "" {
			if src, ok := readSource(path); ok {
				out = append(out, src)
			}
		}
	}
	return out
}

func readSource(path string) (policySource, bool) {
	b, err := readResolved(path)
	if errors.Is(err, fs.ErrNotExist) {
		return policySource{}, false
	}
	return policySource{path: path, body: b, broken: err != nil}, true
}

func (p *Policy) add(doc settingsDoc) {
	for _, r := range doc.Denied {
		if r.ServerName != "" {
			p.DeniedMCP = append(p.DeniedMCP, r.ServerName)
		}
	}
	if doc.Allowed == nil {
		return
	}
	p.AllowList = true
	for _, r := range *doc.Allowed {
		if r.ServerName == "" {
			p.allowOther = true
		} else {
			p.AllowedMCP = append(p.AllowedMCP, r.ServerName)
		}
	}
}

func readResolved(path string) ([]byte, error) {
	if r, err := filepath.EvalSymlinks(path); err == nil {
		path = r
	}
	return safepath.ReadFile(filepath.Dir(path), filepath.Base(path))
}

func (p Policy) Blocks(server string) bool {
	for _, d := range p.DeniedMCP {
		if d == server {
			return true
		}
	}
	if !p.AllowList || p.allowOther {
		return false
	}
	for _, a := range p.AllowedMCP {
		if a == server {
			return false
		}
	}
	return true
}
