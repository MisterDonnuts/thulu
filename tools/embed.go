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

// GithubProxyManifest lists the only calls the GitHub proxy forwards.
func GithubProxyManifest() []byte { return githubProxy }
