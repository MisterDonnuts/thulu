package listpage

import "testing"

func TestSizeStopsAtTheCeilingInsteadOfStartingOver(t *testing.T) {
	for asked, want := range map[int]int{-1: 50, 0: 50, 1: 1, 200: 200, 201: 200, 500: 200} {
		if got := (Request{Limit: asked}).Size(50, 200); got != want {
			t.Errorf("Size for a limit of %d = %d, want %d", asked, got, want)
		}
	}
}
