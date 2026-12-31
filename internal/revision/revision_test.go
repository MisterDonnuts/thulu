package revision

import "testing"

func TestTheSameTextHasTheSameVersion(t *testing.T) {
	if Of("a plan") != Of("a plan") {
		t.Error("one text gave two versions")
	}
	if Of("a plan") == Of("a plan ") {
		t.Error("two texts gave one version")
	}
	if Of("") == "" {
		t.Error("an empty text has no version, so it cannot be told from a missing one")
	}
}

func TestOnlyAStaleBaseWithAnotherTextIsAConflict(t *testing.T) {
	for _, c := range []struct {
		name, base, current, next string
		want                      bool
	}{
		{"no version sent", "", "theirs", "mine", false},
		{"based on the current text", Of("theirs"), "theirs", "mine", false},
		{"based on an older text", Of("before"), "theirs", "mine", true},
		{"the same text is already stored", Of("before"), "mine", "mine", false},
	} {
		if got := Stale(c.base, c.current, c.next); got != c.want {
			t.Errorf("%s: stale = %v, want %v", c.name, got, c.want)
		}
	}
}
