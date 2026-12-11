package dockerx

import (
	"context"
	"path"

	"github.com/docker/docker/api/types"
	"github.com/docker/docker/api/types/container"
)

// Thulu images start under tini; Docker's init (HostConfig.Init) is requested only when the
// container would otherwise have no init as PID 1.

var initPrograms = map[string]bool{
	"tini": true, "tini-static": true, "docker-init": true, "dumb-init": true, "catatonit": true,
}

func StartsWithInit(entrypoint []string) bool {
	return len(entrypoint) > 0 && initPrograms[path.Base(entrypoint[0])]
}

type ImageInspector interface {
	ImageInspectWithRaw(ctx context.Context, imageID string) (types.ImageInspect, []byte, error)
}

func NeedsInit(ctx context.Context, cli ImageInspector, image string, entrypoint []string) bool {
	if len(entrypoint) == 0 {
		insp, _, err := cli.ImageInspectWithRaw(ctx, image)
		if err != nil || insp.Config == nil {
			return true
		}
		entrypoint = insp.Config.Entrypoint
	}
	return !StartsWithInit(entrypoint)
}

func ApplyInit(ctx context.Context, cli ImageInspector, image string, entrypoint []string, hc *container.HostConfig) {
	if NeedsInit(ctx, cli, image, entrypoint) {
		on := true
		hc.Init = &on
	}
}
