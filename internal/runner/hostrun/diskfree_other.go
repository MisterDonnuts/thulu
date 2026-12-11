//go:build !darwin && !linux

package hostrun

import "github.com/MisterDonnuts/thulu/internal/apperr"

type hostDisk struct{}

func (hostDisk) FreeMB(path string) (int64, error) {
	return 0, apperr.Internal("hostrun.errors.disk_probe", "path", path)
}
