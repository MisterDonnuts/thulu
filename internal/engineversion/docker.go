package engineversion

import (
	"bytes"
	"context"
	"io"
	"maps"
	"strings"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/mount"
	"github.com/docker/docker/api/types/network"
	"github.com/docker/docker/pkg/stdcopy"
	ocispec "github.com/opencontainers/image-spec/specs-go/v1"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/dockerx"
	"github.com/MisterDonnuts/thulu/internal/enginecache"
	"github.com/MisterDonnuts/thulu/internal/imageref"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/personallogin"
)

type Docker interface {
	imageref.DockerImages
	enginecache.API
	ContainerCreate(ctx context.Context, config *container.Config, hostConfig *container.HostConfig,
		networkingConfig *network.NetworkingConfig, platform *ocispec.Platform, containerName string) (container.CreateResponse, error)
	ContainerStart(ctx context.Context, container string, options container.StartOptions) error
	ContainerWait(ctx context.Context, containerID string, condition container.WaitCondition) (<-chan container.WaitResponse, <-chan error)
	ContainerLogs(ctx context.Context, container string, options container.LogsOptions) (io.ReadCloser, error)
	ContainerRemove(ctx context.Context, container string, options container.RemoveOptions) error
}

const (
	imageUser    = "node"
	imageHome    = "/home/node"
	outputTail   = 600
	maxOutputLog = 1 << 20
)

type DockerInstaller struct {
	Docker Docker
	Image  func(engineName string) (image, env string)
	Env    func(engineName string) map[string]string
}

func (d *DockerInstaller) Install(ctx context.Context, name string, versions map[string]string, workspaceID string) error {
	cli, ok := cliOf(name)
	if !ok {
		return apperr.NotFound("engineversion.errors.unknown_engine", "engine", name)
	}
	img, imgEnv := d.Image(name)
	if img = imageref.Resolve(img); img == "" {
		return apperr.Precondition("engineversion.errors.no_agent_image", "env", imgEnv)
	}
	if err := imageref.EnsureLocal(ctx, d.Docker, img); err != nil {
		return err
	}
	volume, err := enginecache.Ensure(ctx, d.Docker, enginecache.WorkspaceScope(workspaceID))
	if err != nil {
		return err
	}
	vars := maps.Clone(d.Env(name))
	if vars == nil {
		vars = map[string]string{}
	}
	maps.Copy(vars, Env(versions))
	vars["HOME"], vars[enginecache.EnvDir] = imageHome, enginecache.MountPath
	env := make([]string, 0, len(vars))
	for k, v := range vars {
		env = append(env, k+"="+v)
	}
	out, code, err := d.run(ctx, img, volume, env, cli.Binary)
	if err != nil {
		return err
	}
	want := versions[name]
	if code == 0 && strings.Contains(out.stdout, want) {
		return nil
	}
	if code == 0 && out.stderr == "" {
		return apperr.Precondition("engineversion.errors.image_ignores_choice", "image", img, "reported", clip(out.stdout))
	}
	return apperr.Unprocessable("engineversion.errors.install_failed", "version", want, "detail", clip(out.stderr+"\n"+out.stdout))
}

type output struct{ stdout, stderr string }

func (d *DockerInstaller) run(ctx context.Context, img, volume string, env []string, binary string) (output, int64, error) {
	labels := map[string]string{personallogin.ContainerLabel: binary}
	dockerx.StampInstall(labels)
	script := strings.NewReplacer("DIR", "$"+enginecache.EnvDir, "USER", imageUser).Replace(
		//i18n:ignore a shell command, not a message
		`rm -f "DIR"/.*.failed; chown USER:USER "DIR" && exec gosu USER "$@"`)
	resp, err := d.Docker.ContainerCreate(ctx, &container.Config{
		Image:      img,
		User:       "root",
		Entrypoint: []string{"/bin/sh", "-c", script, "sh"},
		Cmd:        []string{binary, "--version"},
		Env:        env,
		Labels:     labels,
	}, &container.HostConfig{
		Mounts: []mount.Mount{{Type: mount.TypeVolume, Source: volume, Target: enginecache.MountPath}},
	}, nil, nil, "")
	if err != nil {
		return output{}, 0, apperr.Wrap(err, "engineversion.errors.container")
	}
	defer func() {
		logx.Warn(d.Docker.ContainerRemove(context.WithoutCancel(ctx), resp.ID, container.RemoveOptions{Force: true}),
			"engineversion.log.remove_container_failed", "id", resp.ID)
	}()
	waitC, errC := d.Docker.ContainerWait(ctx, resp.ID, container.WaitConditionNextExit)
	if err = d.Docker.ContainerStart(ctx, resp.ID, container.StartOptions{}); err != nil {
		return output{}, 0, apperr.Wrap(err, "engineversion.errors.container")
	}
	var code int64
	select {
	case r := <-waitC:
		code = r.StatusCode
	case err = <-errC:
		return output{}, 0, apperr.Wrap(err, "engineversion.errors.container")
	case <-ctx.Done():
		return output{}, 0, apperr.WrapKind(apperr.KindTimeout, ctx.Err(), "engineversion.errors.container")
	}
	logs, err := d.Docker.ContainerLogs(ctx, resp.ID, container.LogsOptions{ShowStdout: true, ShowStderr: true})
	if err != nil {
		return output{}, 0, apperr.Wrap(err, "engineversion.errors.container")
	}
	defer logs.Close()
	var stdout, stderr bytes.Buffer
	if _, err := stdcopy.StdCopy(&stdout, &stderr, io.LimitReader(logs, maxOutputLog)); err != nil {
		return output{}, 0, apperr.Wrap(err, "engineversion.errors.container")
	}
	return output{stdout: stdout.String(), stderr: stderr.String()}, code, nil
}

func clip(s string) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) > outputTail {
		r = append([]rune("…"), r[len(r)-outputTail:]...)
	}
	return string(r)
}
