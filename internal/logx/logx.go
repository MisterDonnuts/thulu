package logx

import (
	"io"
	"log"
	"strings"
	"unicode"

	"github.com/MisterDonnuts/thulu/internal/i18n"
)

func Warn(err error, key string, args ...any) {
	if err == nil {
		return
	}
	log.Print(i18n.Log("common.log.warn", "message", i18n.Log(key, args...), "err", err))
}

func Safe(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, s)
}

func Close(c io.Closer, name string) {
	if c == nil {
		return
	}
	Warn(c.Close(), "common.log.close_failed", "name", name)
}
