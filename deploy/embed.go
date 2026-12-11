package deploy

import (
	"embed"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/deployfiles"
)

// Files is the deploy tree, listed pattern by pattern without `all:` so the
// gitignored secrets kept in this directory never get embedded; the last pattern
// adds Helm's _*.tpl files, which a directory pattern skips.
//
//go:embed .env.example
//go:embed Caddyfile backup.sh Dockerfile Dockerfile.dev
//go:embed docker-compose.yml docker-compose.caddy.yml docker-compose.dev.yml docker-compose.standalone.yml docker-compose.daemon.yml
//go:embed helm k8s-data-plane
//go:embed helm/octopus/.helmignore helm/octopus/templates/_helpers.tpl helm/octopus/templates/_mcp.tpl
var Files embed.FS

// ReleasePublicKey is the ECDSA P-256 public key the CLI verifies release manifests against.
//
//go:embed octopus-release.pub
var ReleasePublicKey []byte

// Marker is the file whose presence means a directory already holds the deployment tree.
const Marker = "docker-compose.yml"

// Materialize writes the embedded tree into <root>/deploy, leaving existing files untouched, and
// returns the paths it created relative to root.
func Materialize(root string) ([]string, error) {
	written, err := materialize(root)
	if err != nil {
		return written, err
	}
	if err := recordHashes(root); err != nil {
		return written, apperr.Wrap(err, "deploy.errors.materialize", "root", root)
	}
	return written, nil
}

func recordHashes(root string) error {
	rec, err := deployfiles.LoadRecord(root)
	if err != nil {
		return err
	}
	if rec == nil {
		rec = &deployfiles.Record{Files: map[string]string{}}
	}
	tree, err := deployfiles.FromFS(Files)
	if err != nil {
		return err
	}
	dir, err := os.OpenRoot(filepath.Join(root, "deploy"))
	if err != nil {
		return err
	}
	defer func() { _ = dir.Close() }()
	changed := false
	for _, name := range tree.Paths() {
		if rec.Files[name] != "" {
			continue
		}
		disk, readErr := dir.ReadFile(filepath.FromSlash(name))
		if readErr != nil {
			continue
		}
		if h := deployfiles.Hash(disk); h == deployfiles.Hash(tree[name].Body) {
			rec.Files[name] = h
			changed = true
		}
	}
	if !changed {
		return nil
	}
	return deployfiles.SaveRecord(root, rec)
}

func materialize(root string) ([]string, error) {
	var written []string
	err := fs.WalkDir(Files, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		rel := filepath.Join("deploy", filepath.FromSlash(name))
		dst := filepath.Join(root, rel)
		if _, statErr := os.Stat(dst); statErr == nil {
			return nil
		}
		if mkErr := os.MkdirAll(filepath.Dir(dst), 0o750); mkErr != nil {
			return apperr.Wrap(mkErr, "deploy.errors.create_dir", "path", filepath.Dir(rel))
		}
		body, readErr := Files.ReadFile(name)
		if readErr != nil {
			return apperr.Wrap(readErr, "deploy.errors.read_embedded", "name", name)
		}
		if writeErr := os.WriteFile(dst, body, modeFor(name)); writeErr != nil {
			return apperr.Wrap(writeErr, "deploy.errors.write_file", "path", rel)
		}
		written = append(written, rel)
		return nil
	})
	if err != nil {
		return written, apperr.Wrap(err, "deploy.errors.materialize", "root", root)
	}
	return written, nil
}

// embed.FS drops permission bits; without this backup.sh lands at 0644 and the updater's snapshot
// silently falls back to a bare pg_dump.
func modeFor(name string) os.FileMode { return deployfiles.ModeFor(name) }
