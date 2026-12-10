package hostrun

import (
	"golang.org/x/sys/unix"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

// hostDisk reads statfs(2) of the path: the blocks an unprivileged process may still write.
type hostDisk struct{}

func (hostDisk) FreeMB(path string) (int64, error) {
	var st unix.Statfs_t
	if err := unix.Statfs(path, &st); err != nil {
		return 0, apperr.Wrap(err, "hostrun.errors.disk_probe", "path", path)
	}
	if st.Bsize <= 0 {
		return 0, apperr.Internal("hostrun.errors.disk_probe", "path", path)
	}
	return mbOf(st.Bavail, uint64(st.Bsize)), nil
}
