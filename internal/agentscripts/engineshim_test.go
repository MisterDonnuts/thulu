package agentscripts

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const shimFakeNPM = `#!/bin/sh
echo "$*" >>"$FAKE_LOG"
while [ $# -gt 1 ]; do [ "$1" != --prefix ] || prefix=$2; shift; done
case "$1" in *@9.9.9) echo "npm error 404" >&2; exit 1 ;; esac
cat >/dev/null
mkdir -p "$prefix/bin"
printf '#!/bin/sh\necho "%s $*"; cat\n' "$1" >"$prefix/bin/tool"
chmod 755 "$prefix/bin/tool"
`

type shim struct {
	path, cache, log string
	env              []string
}

func newShim(t *testing.T, imageCopy, flock string) *shim {
	t.Helper()
	tmp := t.TempDir()
	src, err := os.ReadFile(filepath.Join(snippetsDir(t), "engine-shim.sh"))
	if err != nil {
		t.Fatal(err)
	}
	s := &shim{path: filepath.Join(tmp, "tool"), cache: filepath.Join(tmp, "cache"), log: filepath.Join(tmp, "npm.log")}
	body := strings.NewReplacer("@ENGINE@", "tool", "@LABEL@", "Tool", "@PACKAGE@", "pkg", "@VERSION@", "1.0.0", "@BIN@", "bin/tool",
		"@IMAGE_COPY@", imageCopy, "@VERSION_ENV@", "OCTOPUS_ENGINE_VERSION_TOOL").Replace(string(src))
	bin := filepath.Join(tmp, "bin")
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	for path, text := range map[string]string{s.path: body, filepath.Join(bin, "npm"): shimFakeNPM, filepath.Join(bin, "flock"): flock} {
		if err := os.WriteFile(path, []byte(text), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	s.env = append(os.Environ(), "PATH="+bin+string(os.PathListSeparator)+os.Getenv("PATH"), "OCTOPUS_LOCALE=en",
		"OCTOPUS_ROOT="+filepath.Dir(snippetsDir(t)), "OCTOPUS_ENGINE_DIR="+s.cache, "FAKE_LOG="+s.log)
	return s
}

func (s *shim) run(t *testing.T, version string) (stdout, stderr string, err error) {
	t.Helper()
	cmd := exec.Command(bashOrSkip(t), s.path, "--print")
	cmd.Env = append(append([]string{}, s.env...), "OCTOPUS_ENGINE_VERSION_TOOL="+version)
	cmd.Stdin = strings.NewReader("the prompt")
	var out, errb strings.Builder
	cmd.Stdout, cmd.Stderr = &out, &errb
	err = cmd.Run()
	return out.String(), errb.String(), err
}

func (s *shim) installs(t *testing.T) int {
	t.Helper()
	b, err := os.ReadFile(s.log)
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return strings.Count(string(b), "\n")
}

const flockOK = "#!/bin/sh\nexit 0\n"

func TestEngineShimRunsTheChosenVersion(t *testing.T) {
	needBash4(t)
	s := newShim(t, "", flockOK)
	for _, tc := range []struct {
		version, want string
		installs      int
	}{
		{"", "pkg@1.0.0", 1},
		{"1.0.0", "pkg@1.0.0", 1},
		{"2.0.0", "pkg@2.0.0", 2},
		{"2.0.0", "pkg@2.0.0", 2},
		{"../../etc; id", "pkg@1.0.0", 2},
		{"9.9.9", "pkg@1.0.0", 3},
		{"9.9.9", "pkg@1.0.0", 3},
	} {
		out, stderr, err := s.run(t, tc.version)
		if err != nil || out != tc.want+" --print\nthe prompt" {
			t.Errorf("%q: out = %q, %v\n%s", tc.version, out, err, stderr)
		}
		if n := s.installs(t); n != tc.installs {
			t.Errorf("%q: %d installs so far, want %d", tc.version, n, tc.installs)
		}
		if warned := strings.Contains(stderr, "WARN: "); warned != (tc.version == "9.9.9") {
			t.Errorf("%q: stderr = %s", tc.version, stderr)
		}
	}
}

func TestEngineShimUsesTheImageCopy(t *testing.T) {
	needBash4(t)
	baked := filepath.Join(t.TempDir(), "baked")
	if err := os.WriteFile(baked, []byte("#!/bin/sh\necho baked; cat\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	s := newShim(t, baked, flockOK)
	if out, stderr, err := s.run(t, ""); err != nil || out != "baked\nthe prompt" || s.installs(t) != 0 {
		t.Errorf("out = %q, %v, %d installs\n%s", out, err, s.installs(t), stderr)
	}
	if out, _, err := s.run(t, "9.9.9"); err != nil || out != "baked\nthe prompt" {
		t.Errorf("fallback = %q, %v", out, err)
	}
}

func TestEngineShimGivesUpWhenAnotherInstallHoldsTheLock(t *testing.T) {
	needBash4(t)
	s := newShim(t, "", "#!/bin/sh\nexit 1\n")
	if out, stderr, err := s.run(t, ""); err == nil || out != "" || !strings.Contains(stderr, "ERROR: ") || s.installs(t) != 0 {
		t.Errorf("out = %q, %v\n%s", out, err, stderr)
	}
}
