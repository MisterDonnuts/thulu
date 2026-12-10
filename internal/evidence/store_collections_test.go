package evidence_test

import (
	"context"
	"strings"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/evidence"
)

// Corridas, the Colecciones menus and the Resumen tell collections apart only by name: a project
// refuses a second collection with the same name, whatever the case, on create and on rename.
func TestCollectionNamesAreUniquePerProject(t *testing.T) {
	s, _ := newStores(t)
	ctx := context.Background()
	mustProject(t, s.DB(), "ws", "p1", "shop", "")
	mustProject(t, s.DB(), "ws", "p2", "blog", "")
	smoke, err := s.CreateCollection(ctx, "ws", "ana", "p1", evidence.CollectionInput{Name: "Smoke"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.CreateCollection(ctx, "ws", "ana", "p1", evidence.CollectionInput{Name: "  sMOKE "}); apperr.KindOf(err) != apperr.KindConflict {
		t.Fatalf("same name, other case: %v", err)
	}
	if _, err = s.CreateCollection(ctx, "ws", "ana", "p2", evidence.CollectionInput{Name: "Smoke"}); err != nil {
		t.Fatalf("same name in another project: %v", err)
	}
	if _, err = s.CreateCollection(ctx, "ws2", "ana", "p1", evidence.CollectionInput{Name: "Smoke"}); err != nil {
		t.Fatalf("same name in another workspace: %v", err)
	}
	nightly, err := s.CreateCollection(ctx, "ws", "ana", "p1", evidence.CollectionInput{Name: "Nightly"})
	if err != nil {
		t.Fatal(err)
	}
	taken := "smoke"
	_, err = s.UpdateCollection(ctx, "ws", nightly.ID, "ana", nightly.Version, evidence.CollectionPatch{Name: &taken})
	if apperr.KindOf(err) != apperr.KindConflict {
		t.Fatalf("rename onto another collection: %v", err)
	}
	if apperr.Code(err) != "evidence.errors.collection_name_taken" {
		t.Fatalf("rename error key: %v", err)
	}
	// Changing only the case of its own name is not a clash.
	recased := "SMOKE"
	got, err := s.UpdateCollection(ctx, "ws", smoke.ID, "ana", smoke.Version, evidence.CollectionPatch{Name: &recased})
	if err != nil || got.Name != "SMOKE" {
		t.Fatalf("recase own name: %v %+v", err, got)
	}
	// Two collections that shared a name before the check (raw rows here) can still be edited.
	if _, err = s.DB().Exec(`UPDATE evidence_collections SET name = 'SMOKE' WHERE id = $1`, nightly.ID); err != nil {
		t.Fatal(err)
	}
	onFail := evidence.OnFailTask
	if _, err = s.UpdateCollection(ctx, "ws", nightly.ID, "ana", nightly.Version, evidence.CollectionPatch{OnFail: &onFail}); err != nil {
		t.Fatalf("edit an old duplicate without renaming it: %v", err)
	}
}

// Colecciones shows a new draft and Duplicar's copy on top: the daemon stores a created collection
// first, so a reload keeps it there. The seeded defaults keep their order (Smoke, then the nightly).
func TestCreatedCollectionsGoFirst(t *testing.T) {
	s, _ := newStores(t)
	ctx := context.Background()
	mustProject(t, s.DB(), "ws", "p1", "shop", "")
	if err := s.EnsureDefaultCollections(ctx, "ws", "p1", "UTC", "en"); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"Smoke (copy)", "Smoke (copy 2)"} {
		if _, err := s.CreateCollection(ctx, "ws", "ana", "p1", evidence.CollectionInput{Name: name}); err != nil {
			t.Fatal(err)
		}
	}
	cols, err := s.ListCollections(ctx, "ws", "p1")
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, c := range cols {
		names = append(names, c.Name)
	}
	if want := "Smoke (copy 2)|Smoke (copy)|Smoke|Full nightly run"; strings.Join(names, "|") != want {
		t.Fatalf("order: %v, want %s", names, want)
	}
}
