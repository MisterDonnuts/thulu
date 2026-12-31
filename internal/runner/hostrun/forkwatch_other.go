//go:build !darwin

package hostrun

import "errors"

func newForkWatch() (forkWatch, error) { return nil, errors.ErrUnsupported }
