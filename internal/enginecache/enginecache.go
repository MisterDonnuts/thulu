package enginecache

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strings"

	"github.com/docker/docker/api/types/volume"
	"github.com/docker/docker/errdefs"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/dockerx"
)

const (
	VolumeLabel = "octopus.engine-cache"
	MountPath   = "/opt/thulu-engines"
	EnvDir      = "OCTOPUS_ENGINE_DIR"

	volumePrefix = "octopus-engines-"
)

var nameUnsafe = regexp.MustCompile(`[^a-zA-Z0-9_.-]`)

func WorkspaceScope(workspaceID string) string { return "ws-" + workspaceID }
func UserScope(userID string) string           { return "user-" + userID }

func VolumeName(scope string) string {
	clean := nameUnsafe.ReplaceAllString(scope, "-")
	if clean != scope {
		sum := sha256.Sum256([]byte(scope))
		clean = strings.Trim(clean, "-") + "-" + hex.EncodeToString(sum[:4])
	}
	name := volumePrefix
	if id := nameUnsafe.ReplaceAllString(dockerx.InstallID(), "-"); id != "" {
		name += id[:min(8, len(id))] + "-"
	}
	return name + clean
}

type API interface {
	VolumeInspect(ctx context.Context, volumeID string) (volume.Volume, error)
	VolumeCreate(ctx context.Context, options volume.CreateOptions) (volume.Volume, error)
}

func Ensure(ctx context.Context, api API, scope string) (string, error) {
	if strings.TrimPrefix(strings.TrimPrefix(scope, "ws-"), "user-") == "" {
		return "", apperr.Precondition("enginecache.errors.no_scope")
	}
	name := VolumeName(scope)
	v, err := api.VolumeInspect(ctx, name)
	if err != nil && !errdefs.IsNotFound(err) {
		return "", apperr.Wrap(err, "enginecache.errors.volume")
	}
	if err != nil {
		labels := map[string]string{VolumeLabel: scope}
		dockerx.StampInstall(labels)
		if v, err = api.VolumeCreate(ctx, volume.CreateOptions{Name: name, Labels: labels}); err != nil {
			return "", apperr.Wrap(err, "enginecache.errors.volume")
		}
	}
	if v.Labels[VolumeLabel] != scope || dockerx.ForeignInstall(v.Labels) {
		return "", apperr.Conflict("enginecache.errors.volume_taken", "volume", name)
	}
	return name, nil
}
