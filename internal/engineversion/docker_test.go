package engineversion

import (
	"bytes"
	"context"
	"errors"
	"io"
	"slices"
	"strings"
	"testing"

	"github.com/docker/docker/api/types"
	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/image"
	"github.com/docker/docker/api/types/network"
	"github.com/docker/docker/api/types/volume"
	"github.com/docker/docker/errdefs"
	"github.com/docker/docker/pkg/stdcopy"
	ocispec "github.com/opencontainers/image-spec/specs-go/v1"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/engine/claudecode"
	"github.com/MisterDonnuts/thulu/internal/enginecache"
)

type fakeDocker struct {
	stdout, stderr string
	exit           int64
	cfg            *container.Config
	host           *container.HostConfig
	removed        []string
}

func (d *fakeDocker) ImageInspectWithRaw(context.Context, string) (types.ImageInspect, []byte, error) {
	return types.ImageInspect{}, nil, nil
}

func (d *fakeDocker) ImagePull(context.Context, string, image.PullOptions) (io.ReadCloser, error) {
	return io.NopCloser(strings.NewReader("")), nil
}

func (d *fakeDocker) VolumeCreate(_ context.Context, o volume.CreateOptions) (volume.Volume, error) {
	return volume.Volume{Name: o.Name, Labels: o.Labels}, nil
}

func (d *fakeDocker) VolumeInspect(_ context.Context, name string) (volume.Volume, error) {
	return volume.Volume{}, errdefs.NotFound(errors.New(name))
}

func (d *fakeDocker) ContainerCreate(_ context.Context, cfg *container.Config, host *container.HostConfig,
	_ *network.NetworkingConfig, _ *ocispec.Platform, _ string,
) (container.CreateResponse, error) {
	d.cfg, d.host = cfg, host
	return container.CreateResponse{ID: "c1"}, nil
}

func (d *fakeDocker) ContainerStart(context.Context, string, container.StartOptions) error {
	return nil
}

func (d *fakeDocker) ContainerWait(context.Context, string, container.WaitCondition) (<-chan container.WaitResponse, <-chan error) {
	c := make(chan container.WaitResponse, 1)
	c <- container.WaitResponse{StatusCode: d.exit}
	return c, make(chan error)
}

func (d *fakeDocker) ContainerLogs(context.Context, string, container.LogsOptions) (io.ReadCloser, error) {
	var b bytes.Buffer
	_, _ = stdcopy.NewStdWriter(&b, stdcopy.Stdout).Write([]byte(d.stdout))
	_, _ = stdcopy.NewStdWriter(&b, stdcopy.Stderr).Write([]byte(d.stderr))
	return io.NopCloser(&b), nil
}

func (d *fakeDocker) ContainerRemove(_ context.Context, id string, _ container.RemoveOptions) error {
	d.removed = append(d.removed, id)
	return nil
}

func TestDockerInstallProvesTheVersion(t *testing.T) {
	versions := map[string]string{claudecode.Name: "99.0.0"}
	cases := map[string]struct {
		docker fakeDocker
		key    string
		text   string
	}{
		"installed": {docker: fakeDocker{stdout: "99.0.0 (Claude Code)\n", stderr: "Claude Code 99.0.0 installed in 5 s\n"}},
		"fell back": {fakeDocker{stdout: "2.0.0 (Claude Code)\n", stderr: "npm error ETIMEDOUT\n"},
			"engineversion.errors.install_failed", "ETIMEDOUT"},
		"does not start":    {fakeDocker{stderr: "Illegal instruction\n", exit: 132}, "engineversion.errors.install_failed", "Illegal instruction"},
		"an image of yours": {fakeDocker{stdout: "2.0.0 (Claude Code)\n"}, "engineversion.errors.image_ignores_choice", "corp/agent:1"},
	}
	for label, tc := range cases {
		d := &DockerInstaller{Docker: &tc.docker,
			Image: func(string) (string, string) { return "corp/agent:1", "X" },
			Env: func(string) map[string]string {
				return map[string]string{"HTTPS_PROXY": "http://proxy:3128", "HOME": "/x"}
			}}
		err := d.Install(t.Context(), claudecode.Name, versions, "ws1")
		if apperr.Code(err) != tc.key && (tc.key != "" || err != nil) {
			t.Errorf("%s: err = %v, want %q", label, err, tc.key)
		}
		if tc.text != "" && !strings.Contains(err.Error(), tc.text) {
			t.Errorf("%s: %q does not say %q", label, err, tc.text)
		}
		if len(tc.docker.removed) != 1 {
			t.Errorf("%s: the container was left behind", label)
		}
		env := tc.docker.cfg.Env
		for _, want := range []string{"OCTOPUS_ENGINE_VERSION_CLAUDE_CODE=99.0.0", "HTTPS_PROXY=http://proxy:3128", "HOME=/home/node"} {
			if !slices.Contains(env, want) {
				t.Errorf("%s: env %v lacks %s", label, env, want)
			}
		}
		if m := tc.docker.host.Mounts; len(m) != 1 || m[0].Target != enginecache.MountPath || !slices.Equal([]string(tc.docker.cfg.Cmd), []string{"claude", "--version"}) {
			t.Errorf("%s: mounts %+v, cmd %v", label, m, tc.docker.cfg.Cmd)
		}
	}

	d := &DockerInstaller{Docker: &fakeDocker{}, Image: func(string) (string, string) { return "", "OCTOPUS_AGENT_CODEX_IMAGE" }}
	if err := d.Install(t.Context(), claudecode.Name, versions, "ws1"); apperr.Code(err) != "engineversion.errors.no_agent_image" {
		t.Errorf("without an image: %v", err)
	}
}
