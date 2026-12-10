package api

import (
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/MisterDonnuts/thulu/internal/task"
)

func TestTestsTaskName(t *testing.T) {
	long := strings.Repeat("palabra ", 12)
	cases := []struct {
		name  string
		task  task.Task
		want  string
		check func(string) bool
	}{
		{name: "key prefix", task: task.Task{ID: "19c9db0011223344", Title: "SHOP-3039: Login con Google"}, want: "SHOP-3039"},
		{name: "title without key", task: task.Task{ID: "19c9db0011223344", Title: "  E2E:  candidatos de Pruebas "},
			want: "E2E: candidatos de Pruebas"},
		{name: "no title", task: task.Task{ID: "19c9db0011223344"}, want: "19c9db"},
		{name: "long title is cut", task: task.Task{ID: "19c9db0011223344", Title: long},
			check: func(s string) bool {
				return utf8.RuneCountInString(s) == testsTaskNameMax && strings.HasSuffix(s, "…") &&
					!strings.HasSuffix(s, " …")
			}},
	}
	for _, c := range cases {
		got := testsTaskName(&c.task)
		if c.check != nil {
			if !c.check(got) {
				t.Errorf("%s: got %q", c.name, got)
			}
			continue
		}
		if got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
}
