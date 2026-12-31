package api

import (
	"net/http"
	"strconv"

	"github.com/MisterDonnuts/thulu/internal/listpage"
)

const nextCursorHeader = "X-Next-Cursor"

func pageFromQuery(w http.ResponseWriter, r *http.Request) (listpage.Request, bool) {
	q := r.URL.Query()
	var p listpage.Request
	if n, err := strconv.Atoi(q.Get("limit")); err == nil && n > 0 {
		p.Limit = n
	}
	p = p.Clamp(listpage.MaxLimit)

	if c := q.Get("cursor"); c != "" {
		if _, err := listpage.Decode(c); err != nil {
			writeErrKey(w, r, http.StatusBadRequest, "api.server.errors.invalid_cursor")
			return listpage.Request{}, false
		}
		p.Cursor = c
	}
	return p, true
}

func setNextCursor(w http.ResponseWriter, cursor string) {
	if cursor != "" {
		w.Header().Set(nextCursorHeader, cursor)
	}
}
