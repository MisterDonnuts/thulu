//go:build !darwin && !linux

package hostrun

import "github.com/MisterDonnuts/thulu/internal/apperr"

// hostDisk cannot read the free disk here; the disk checks then do nothing.
type hostDisk struct{}

func (hostDisk) FreeMB(path string) (int64, error) {
	return 0, apperr.Internal("hostrun.errors.disk_probe", "path", path)
}
