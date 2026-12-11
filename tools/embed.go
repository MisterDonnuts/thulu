// Package tools embeds the tool.yaml and skill.md of each MCP server shipped with Thulu.
//
// The patterns name each file: a directory pattern would sweep in node_modules/, and a glob over
// */tool.yaml would ship any scratch server. embed_test.go checks every server is listed.
package tools

import (
	"embed"
	"io/fs"
)

//go:embed thulu-browser/tool.yaml thulu-browser/skill.md
//go:embed thulu-cloud/tool.yaml thulu-cloud/skill.md
//go:embed thulu-figma/tool.yaml thulu-figma/skill.md
//go:embed thulu-github/tool.yaml thulu-github/skill.md
//go:embed thulu-sandbox/tool.yaml thulu-sandbox/skill.md
//go:embed octopus-api/tool.yaml
var native embed.FS

// Native returns the shipped servers' tool.yaml and skill.md files, one directory per server.
func Native() fs.FS { return native }

//go:embed thulu-github/github-proxy.json
var githubProxy []byte

// GithubProxyManifest is thulu-github's call table, the only calls the daemon's GitHub proxy
// forwards.
func GithubProxyManifest() []byte { return githubProxy }
