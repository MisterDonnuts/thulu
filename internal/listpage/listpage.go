package listpage

import (
	"encoding/base64"
	"strconv"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

const MaxLimit = 500

type Request struct {
	Limit  int
	Cursor string
}

func (r Request) Clamp(ceiling int) Request {
	if r.Limit > ceiling {
		r.Limit = ceiling
	}
	return r
}

func (r Request) Size(def, ceiling int) int {
	if r.Limit <= 0 {
		return def
	}
	return min(r.Limit, ceiling)
}

type Key struct {
	At time.Time
	ID string
}

var ErrBadCursor error = apperr.Invalid("listpage.errors.invalid_cursor")

func Encode(k Key) string {
	return base64.RawURLEncoding.EncodeToString(
		[]byte(strconv.FormatInt(k.At.UTC().UnixNano(), 10) + "|" + k.ID))
}

func Decode(token string) (Key, error) {
	raw, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil {
		return Key{}, ErrBadCursor
	}
	nanos, id, ok := strings.Cut(string(raw), "|")
	if !ok {
		return Key{}, ErrBadCursor
	}
	n, err := strconv.ParseInt(nanos, 10, 64)
	if err != nil {
		return Key{}, ErrBadCursor
	}
	return Key{At: time.Unix(0, n).UTC(), ID: id}, nil
}

func Cut[T any](rows []T, limit int, key func(*T) Key) (page []T, cursor string) {
	if len(rows) <= limit {
		return rows, ""
	}
	return rows[:limit], Encode(key(&rows[limit-1]))
}
