// Command deploy-bundle writes octopus_<version>_deploy.tar.gz from deploy.Files.
// The archive must stay reproducible (sorted entries, fixed timestamps and owners)
// so the manifest sha256 can be rebuilt, and hold only plain files relative to deploy/.
package main

import (
	"archive/tar"
	"compress/gzip"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/deploy"
	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/i18n"
)

func main() {
	configureLocale()
	out := flag.String("o", "", i18n.Text("deploybundle.cli.flag_out"))
	flag.Parse()
	if *out == "" {
		fmt.Fprintln(os.Stderr, i18n.Text("deploybundle.cli.usage"))
		os.Exit(2)
	}
	f, err := os.Create(*out) // #nosec G304 -- the workflow names the output
	if err == nil {
		err = write(f, deploy.Files)
		if cerr := f.Close(); err == nil {
			err = cerr
		}
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, i18n.Text("deploybundle.cli.error", "err", apperr.Text(err)))
		os.Exit(1)
	}
}

func configureLocale() {
	for _, env := range []string{"OCTOPUS_LOCALE", "LC_ALL", "LC_MESSAGES", "LANG"} {
		if v := os.Getenv(env); v != "" {
			i18n.SetDaemonLocale(i18n.Negotiate(v))
			return
		}
	}
}

var epoch = time.Unix(0, 0).UTC()

func write(w io.Writer, files fs.FS) error {
	var names []string
	if err := fs.WalkDir(files, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() {
			names = append(names, name)
		}
		return nil
	}); err != nil {
		return err
	}
	sort.Strings(names)

	gz, err := gzip.NewWriterLevel(w, gzip.BestCompression)
	if err != nil {
		return err
	}
	gz.ModTime = epoch
	tw := tar.NewWriter(gz)
	for _, name := range names {
		body, err := fs.ReadFile(files, name)
		if err != nil {
			return err
		}
		mode := int64(0o644)
		if strings.HasSuffix(name, ".sh") {
			mode = 0o755
		}
		if err := tw.WriteHeader(&tar.Header{
			Typeflag: tar.TypeReg,
			Name:     name,
			Mode:     mode,
			Size:     int64(len(body)),
			ModTime:  epoch,
			Format:   tar.FormatPAX,
		}); err != nil {
			return err
		}
		if _, err := tw.Write(body); err != nil {
			return err
		}
	}
	if err := tw.Close(); err != nil {
		return err
	}
	return gz.Close()
}
