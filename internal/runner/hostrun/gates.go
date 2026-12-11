package hostrun

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/MisterDonnuts/thulu/images"
	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/gatesprofile"
)

// The thulu-gates cache lives in the runner's work dir, never in a client repo or the job's tmp, so
// every job reuses what earlier jobs measured.
func (c *Config) gatesCacheDir() string { return filepath.Join(c.WorkDir, "cache", "thulu-gates") }

func (j *job) gatesProfilePath() string { return filepath.Join(j.root, "thulu-gates", "profile.json") }

// The job's copy of the thulu-gates CLI, laid out as the images do under /opt/thulu-gates, and the
// folder the job puts first on its PATH, with `thulu-gates` in it.
func (j *job) gatesHome() string { return filepath.Join(j.root, "thulu-gates", "cli") }
func (j *job) binDir() string    { return filepath.Join(j.root, "bin") }

func (j *job) writeGatesCLI() error {
	home := j.gatesHome()
	err := fs.WalkDir(images.ThuluGates, images.ThuluGatesRoot, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := images.ThuluGates.ReadFile(p)
		if err != nil {
			return apperr.Wrap(err, "hostrun.errors.runtime", "file", p)
		}
		full := filepath.Join(home, filepath.FromSlash(strings.TrimPrefix(p, images.ThuluGatesRoot+"/")))
		mode := os.FileMode(0o644)
		if strings.HasPrefix(p, images.ThuluGatesRoot+"/bin/") {
			mode = 0o755
		}
		if err := os.MkdirAll(filepath.Dir(full), 0o750); err != nil {
			return apperr.Wrap(err, "hostrun.errors.runtime", "file", p)
		}
		if err := os.WriteFile(full, b, mode); err != nil {
			return apperr.Wrap(err, "hostrun.errors.runtime", "file", p)
		}
		return nil
	})
	if err != nil {
		return apperr.Wrap(err, "hostrun.errors.runtime_copy", "path", home)
	}
	return j.linkGatesCLI()
}

func (j *job) linkGatesCLI() error {
	link := filepath.Join(j.binDir(), "thulu-gates")
	if err := os.MkdirAll(j.binDir(), 0o750); err != nil {
		return apperr.Wrap(err, "hostrun.errors.run_dir", "path", j.root)
	}
	if err := os.Remove(link); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return apperr.Wrap(err, "hostrun.errors.run_dir", "path", j.root)
	}
	if err := os.Symlink(filepath.Join(j.gatesHome(), "bin", "thulu-gates.js"), link); err != nil {
		return apperr.Wrap(err, "hostrun.errors.run_dir", "path", j.root)
	}
	return nil
}

func (j *job) writeGatesProfile() error {
	byName := map[string]string{}
	for i := range j.spec.Projects {
		p := &j.spec.Projects[i]
		byName[mountName(*p)] = string(p.GatesProfile)
	}
	body := gatesprofile.File(byName)
	if body == nil {
		return nil
	}
	path := j.gatesProfilePath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return apperr.Wrap(err, "hostrun.errors.run_dir", "path", j.root)
	}
	if err := os.WriteFile(path, body, 0o600); err != nil {
		return apperr.Wrap(err, "hostrun.errors.run_dir", "path", j.root)
	}
	return nil
}

// A shell that puts another thulu-gates first on PATH (a .zshrc prepending ~/.local/bin) still runs
// the job's copy: that copy sees $THULU_GATES_HOME and hands over. A profile from the person's
// shell is dropped.
func (j *job) gatesEnv(m map[string]string) {
	m[gatesprofile.HomeEnv] = j.gatesHome()
	if p := m["PATH"]; p != "" {
		m["PATH"] = j.binDir() + string(os.PathListSeparator) + p
	} else {
		m["PATH"] = j.binDir() + string(os.PathListSeparator) + os.Getenv("PATH")
	}
	if m[gatesprofile.CacheEnv] == "" {
		m[gatesprofile.CacheEnv] = j.r.cfg.gatesCacheDir()
	}
	delete(m, gatesprofile.Env)
	if _, err := os.Stat(j.gatesProfilePath()); err == nil {
		m[gatesprofile.Env] = j.gatesProfilePath()
	}
}
