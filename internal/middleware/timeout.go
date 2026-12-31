package middleware

import (
	"context"
	"net/http"
	"os"
	"time"
)

const DefaultRequestTimeout = 45 * time.Second

func RequestTimeout() time.Duration {
	raw := os.Getenv("OCTOPUS_REQUEST_TIMEOUT")
	if raw == "" {
		return DefaultRequestTimeout
	}
	if raw == "off" {
		return 0
	}
	d, err := time.ParseDuration(raw)
	if err != nil || d < 0 {
		return DefaultRequestTimeout
	}
	return d
}

func Timeout(d time.Duration, exempt func(*http.Request) bool, next http.Handler) http.Handler {
	if d <= 0 {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if exempt != nil && exempt(r) {
			next.ServeHTTP(w, r)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), d)
		defer cancel()
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}
