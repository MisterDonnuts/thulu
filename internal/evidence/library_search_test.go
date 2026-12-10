package evidence_test

import (
	"context"
	"strings"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/evidence"
)

// The library search ignores accents and case on both sides, as the web's pickers do: people type
// "titulo" for "Título" and "TITULO" for "título". Characters LIKE treats as wildcards still match only
// themselves.
func TestLibrarySearchIgnoresAccents(t *testing.T) {
	s, _ := newStores(t)
	ctx := context.Background()
	mustProject(t, s.DB(), "ws", "p1", "tips", "")
	for _, title := range []string{"Muestra el título", "Canción en pantalla", "AÑADIR PROPINA", "Sumar 50%", "Login"} {
		if _, err := s.CreateCase(ctx, "ws", "ana", evidence.Case{Title: title, ProjectID: "p1", Take: mustTake(t),
			TakeSource: evidence.SourceUpload}); err != nil {
			t.Fatal(err)
		}
	}
	search := func(q string) string {
		t.Helper()
		lib, err := s.Library(ctx, "ws", "p1", evidence.FilterAll, q)
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, f := range lib.Features {
			for _, r := range f.Cases {
				got = append(got, r.Title)
			}
		}
		for _, r := range lib.NoFeature {
			got = append(got, r.Title)
		}
		return strings.Join(got, ",")
	}
	for q, want := range map[string]string{
		"titulo":  "Muestra el título",
		"TÍTULO":  "Muestra el título",
		"cancion": "Canción en pantalla",
		"añadir":  "AÑADIR PROPINA",
		"anadir":  "AÑADIR PROPINA",
		"50%":     "Sumar 50%",
		"5_%":     "",
		"EV-5":    "Login",
	} {
		if got := search(q); got != want {
			t.Errorf("search %q = %q, want %q", q, got, want)
		}
	}
}
