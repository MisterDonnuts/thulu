package safepath

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

func clean(name string) string { return strings.TrimPrefix(name, "/") }

func Rel(base, full string) (string, error) {
	rel, err := filepath.Rel(base, full)
	if err != nil {
		return "", err
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		return "", os.ErrPermission
	}
	return rel, nil
}

func ReadFile(dir, name string) ([]byte, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	return root.ReadFile(clean(name))
}

func WriteFile(dir, name string, data []byte, perm os.FileMode) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	return root.WriteFile(clean(name), data, perm)
}

func Open(dir, name string) (*os.File, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	return root.Open(clean(name))
}

func Create(dir, name string) (*os.File, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	return root.Create(clean(name))
}

func Stat(dir, name string) (os.FileInfo, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	return root.Stat(clean(name))
}

func MkdirAll(dir, name string, perm os.FileMode) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	return root.MkdirAll(clean(name), perm)
}

// A name resolving to dir itself ("", ".", "a/..") is refused: an empty id must not remove every
// task's files.
func RemoveAll(dir, name string) error {
	name = filepath.Clean(clean(name))
	if name == "." || name == string(os.PathSeparator) {
		return os.ErrPermission
	}
	root, err := os.OpenRoot(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer root.Close()
	return root.RemoveAll(name)
}
