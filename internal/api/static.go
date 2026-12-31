package api

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/internal/i18n"

	"github.com/MisterDonnuts/thulu/internal/middleware"
)

type spaHandler struct {
	root  fs.FS
	files map[string]*staticFile
	mu    sync.Mutex
}

type staticFile struct {
	raw, gz []byte
	etag    string
}

func newSPAHandler(root fs.FS) *spaHandler {
	sub, err := fs.Sub(root, "dist")
	if err != nil {
		panic("spaHandler: " + err.Error())
	}
	return &spaHandler{root: sub, files: map[string]*staticFile{}}
}

func (h *spaHandler) IsAsset(reqPath string) bool {
	if isHashedAssetPath(reqPath) {
		return true
	}
	name := strings.Trim(path.Clean("/"+reqPath), "/")
	if name == "" {
		return true
	}
	_, err := fs.Stat(h.root, name)
	return err == nil
}

func (h *spaHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeErrKey(w, r, http.StatusNotFound, "api.static.errors.no_such_endpoint", "method", r.Method, "path", r.URL.Path)
		return
	}

	if strings.HasPrefix(r.URL.Path, "/auth/") {
		writeErrKey(w, r, http.StatusNotFound, "api.static.errors.no_such_endpoint", "method", r.Method, "path", r.URL.Path)
		return
	}

	if isHashedAssetPath(r.URL.Path) && !h.exists(r.URL.Path) {
		//i18n:ignore HTTP header value, not a message
		w.Header().Set("Cache-Control", "no-store")
		http.NotFound(w, r)
		return
	}

	w.Header().Set("Content-Security-Policy", middleware.CSPWebApp)

	served, found := h.servePath(r.URL.Path)
	served = h.localized(served, i18n.RequestLocale(r))
	if !strings.HasPrefix(served, "/"+hashedAssetDir+"/") {
		//i18n:ignore HTTP header value, not a message
		w.Header().Add("Vary", "Accept-Language, Cookie")
	}
	setCacheControl(w, served)
	h.serveFile(w, r, fileName(served), found)
}

func fileName(servePath string) string {
	name := strings.Trim(servePath, "/")
	if name == "" {
		return "index.html"
	}
	if strings.HasSuffix(servePath, "/") {
		return name + "/index.html"
	}
	return name
}

func (h *spaHandler) serveFile(w http.ResponseWriter, r *http.Request, name string, found bool) {
	f := h.file(name)
	if f == nil {
		http.NotFound(w, r)
		return
	}
	hd := w.Header()
	ctype := mime.TypeByExtension(path.Ext(name))
	if ctype == "" {
		ctype = http.DetectContentType(f.raw)
	}
	hd.Set("Content-Type", ctype)

	body, etag := f.raw, f.etag
	if f.gz != nil {
		hd.Add("Vary", "Accept-Encoding")
		if acceptsGzip(r) {
			body, etag = f.gz, f.etag+"-gz"
			hd.Set("Content-Encoding", "gzip")
		}
	}
	if !found {
		http.ServeContent(notFoundWriter{w}, r, name, time.Time{}, bytes.NewReader(body))
		return
	}
	hd.Set("ETag", `"`+etag+`"`)
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(body))
}

type notFoundWriter struct{ http.ResponseWriter }

func (w notFoundWriter) WriteHeader(int) { w.ResponseWriter.WriteHeader(http.StatusNotFound) }

func (h *spaHandler) file(name string) *staticFile {
	h.mu.Lock()
	f := h.files[name]
	h.mu.Unlock()
	if f != nil {
		return f
	}
	raw, err := fs.ReadFile(h.root, name)
	if err != nil {
		return nil
	}
	sum := sha256.Sum256(raw)
	f = &staticFile{raw: raw, etag: hex.EncodeToString(sum[:12])}
	if gz := compress(name, raw); len(gz) > 0 && len(gz) < len(raw) {
		f.gz = gz
	}
	h.mu.Lock()
	h.files[name] = f
	h.mu.Unlock()
	return f
}

func compress(name string, raw []byte) []byte {
	switch path.Ext(name) {
	case ".html", ".js", ".css", ".svg", ".json", ".txt", ".webmanifest":
	default:
		return nil
	}
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	_, err := zw.Write(raw)
	if err = errors.Join(err, zw.Close()); err != nil {
		return nil
	}
	return buf.Bytes()
}

func acceptsGzip(r *http.Request) bool {
	for part := range strings.SplitSeq(strings.Join(r.Header.Values("Accept-Encoding"), ","), ",") {
		name, params, _ := strings.Cut(part, ";")
		if !strings.EqualFold(strings.TrimSpace(name), "gzip") {
			continue
		}
		q, ok := strings.CutPrefix(strings.ReplaceAll(params, " ", ""), "q=")
		if !ok {
			return true
		}
		n, err := strconv.ParseFloat(q, 64)
		return err == nil && n > 0
	}
	return false
}

func setCacheControl(w http.ResponseWriter, servePath string) {
	if strings.HasPrefix(servePath, "/"+hashedAssetDir+"/") {
		//i18n:ignore HTTP header value, not a message
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
}

const hashedAssetDir = "_astro"

func isHashedAssetPath(reqPath string) bool {
	p := path.Clean("/" + reqPath)
	return p == "/"+hashedAssetDir || strings.HasPrefix(p, "/"+hashedAssetDir+"/")
}

func (h *spaHandler) exists(reqPath string) bool {
	info, err := fs.Stat(h.root, strings.Trim(path.Clean("/"+reqPath), "/"))
	return err == nil && !info.IsDir()
}

const localeDir = "_locales"

func (h *spaHandler) localized(servePath, locale string) string {
	if locale == i18n.SourceLocale || strings.HasPrefix(servePath, "/"+hashedAssetDir+"/") {
		return servePath
	}
	candidate := "/" + localeDir + "/" + locale + servePath
	name := strings.Trim(candidate, "/")
	if strings.HasSuffix(candidate, "/") {
		name += "/index.html"
	}
	if _, err := fs.Stat(h.root, name); err != nil {
		return servePath
	}
	return candidate
}

const notFoundPage = "404.html"

func (h *spaHandler) servePath(reqPath string) (string, bool) {
	name := strings.Trim(path.Clean("/"+reqPath), "/")
	if name == "" {
		return "/", true
	}
	if h.exists(name) {
		return "/" + name, name != notFoundPage
	}
	if h.exists(name + "/index.html") {
		return "/" + name + "/", true
	}
	return "/" + notFoundPage, false
}
