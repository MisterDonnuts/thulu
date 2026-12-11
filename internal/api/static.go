package api

import (
	"io/fs"
	"net/http"
	"path"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/i18n"

	"github.com/MisterDonnuts/thulu/internal/middleware"
)

type spaHandler struct {
	root fs.FS
}

func newSPAHandler(root fs.FS) *spaHandler {
	sub, err := fs.Sub(root, "dist")
	if err != nil {
		panic("spaHandler: " + err.Error())
	}
	return &spaHandler{root: sub}
}

// Overlap with API paths (e.g. /agents) is safe: API routes are gated by RequireRole independently.
// Every path under the hashed-asset dir counts, present or not, so a stale chunk gets the handler's
// 404 instead of the auth gate's answer.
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

	// A chunk from an older build requested by a tab opened before a deploy: the HTML shell with
	// 200 would make the dynamic import fail with a MIME error instead of a 404.
	if isHashedAssetPath(r.URL.Path) && !h.exists(r.URL.Path) {
		//i18n:ignore HTTP header value, not a message
		w.Header().Set("Cache-Control", "no-store")
		http.NotFound(w, r)
		return
	}

	w.Header().Set("Content-Security-Policy", middleware.CSPWebApp)

	r2 := r.Clone(r.Context())
	r2.URL.Path = h.localized(h.servePath(r.URL.Path), i18n.RequestLocale(r))
	if !strings.HasPrefix(r2.URL.Path, "/"+hashedAssetDir+"/") {
		//i18n:ignore HTTP header value, not a message
		w.Header().Add("Vary", "Accept-Language, Cookie")
	}
	setCacheControl(w, r2.URL.Path)
	http.FileServerFS(h.root).ServeHTTP(w, r2)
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

// Must match the locale output dir of web/scripts/build-locales.mjs.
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

func (h *spaHandler) servePath(reqPath string) string {
	name := strings.Trim(path.Clean("/"+reqPath), "/")
	if name == "" {
		return "/"
	}

	info, err := fs.Stat(h.root, name)
	if err != nil {
		return "/"
	}
	if info.IsDir() {
		return "/" + name + "/"
	}
	return "/" + name
}
