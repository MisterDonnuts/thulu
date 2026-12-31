package auth

import (
	"crypto/rand"
	"encoding/base64"
	"net/http"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/middleware"
)

const (
	CookieAccess  = "octopus_at"
	CookieRefresh = "octopus_rt"
	CookieCSRF    = "octopus_csrf"
)

const refreshCookieTTL = 7 * 24 * time.Hour

const cookieSameSite = http.SameSiteStrictMode

func requestIsSecure(r *http.Request) bool {
	if r == nil {
		return true
	}
	if r.TLS != nil {
		return true
	}
	proto := r.Header.Get("X-Forwarded-Proto")
	if proto == "" || !middleware.PeerIsTrustedProxy(r) {
		return false
	}
	if i := strings.LastIndexByte(proto, ','); i >= 0 {
		proto = proto[i+1:]
	}
	return strings.EqualFold(strings.TrimSpace(proto), "https")
}

func NewCSRFToken() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

func SetAuthCookies(w http.ResponseWriter, accessToken, refreshToken, csrf string, accessExpiry time.Time, secure bool) {
	refreshMaxAge := int(refreshCookieTTL.Seconds())

	http.SetCookie(w, &http.Cookie{
		Name:     CookieAccess,
		Value:    accessToken,
		Path:     "/",
		HttpOnly: true,
		Secure:   secure,
		SameSite: cookieSameSite,
		Expires:  accessExpiry,
	})
	http.SetCookie(w, &http.Cookie{
		Name:     CookieRefresh,
		Value:    refreshToken,
		Path:     "/",
		HttpOnly: true,
		Secure:   secure,
		SameSite: cookieSameSite,
		MaxAge:   refreshMaxAge,
	})
	http.SetCookie(w, &http.Cookie{
		Name:     CookieCSRF,
		Value:    csrf,
		Path:     "/",
		HttpOnly: false,
		Secure:   secure,
		SameSite: cookieSameSite,
		MaxAge:   refreshMaxAge,
	})
}

func ClearAuthCookies(w http.ResponseWriter, secure bool) {
	for _, name := range []string{CookieAccess, CookieRefresh, CookieCSRF} {
		http.SetCookie(w, &http.Cookie{
			Name:     name,
			Value:    "",
			Path:     "/",
			HttpOnly: name != CookieCSRF,
			Secure:   secure,
			SameSite: cookieSameSite,
			MaxAge:   -1,
		})
	}
}

func setSessionCookies(w http.ResponseWriter, r *http.Request, t *tokenResponse) error {
	csrf, err := NewCSRFToken()
	if err != nil {
		return err
	}
	SetAuthCookies(w, t.AccessToken, t.RefreshToken, csrf, t.ExpiresAt, requestIsSecure(r))
	return nil
}

func writeDevSessionCookies(w http.ResponseWriter, tok, csrf string, secure bool, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name: CookieDevSession, Value: tok, Path: "/",
		HttpOnly: true, Secure: secure, SameSite: cookieSameSite, MaxAge: maxAge,
	})
	http.SetCookie(w, &http.Cookie{
		Name: CookieCSRF, Value: csrf, Path: "/",
		HttpOnly: false, Secure: secure, SameSite: cookieSameSite, MaxAge: maxAge,
	})
}

func AttachDevSession(req *http.Request, tok string) {
	if tok == "" {
		return
	}
	req.AddCookie(&http.Cookie{Name: CookieDevSession, Value: tok})
	if !isSafeMethod(req.Method) {
		const pair = "cli"
		req.AddCookie(&http.Cookie{Name: CookieCSRF, Value: pair})
		req.Header.Set("X-CSRF-Token", pair)
	}
}

func SetFlowBindCookie(w http.ResponseWriter, r *http.Request, name, path, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name: name, Value: value, Path: path, MaxAge: maxAge,
		HttpOnly: true, Secure: requestIsSecure(r), SameSite: http.SameSiteLaxMode,
	})
}

func ClearFlowBindCookie(w http.ResponseWriter, r *http.Request, name, path string) {
	http.SetCookie(w, &http.Cookie{
		Name: name, Path: path, MaxAge: -1,
		HttpOnly: true, Secure: requestIsSecure(r), SameSite: http.SameSiteLaxMode,
	})
}
