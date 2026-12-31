package task

import (
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
)

func textTask(t *testing.T, store *Store) *Task {
	t.Helper()
	tk := &Task{WorkspaceID: testWS, Title: "Export to CSV", Body: "First plan."}
	if err := store.Create(t.Context(), tk); err != nil {
		t.Fatal(err)
	}
	got, err := store.Get(t.Context(), tk.ID)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func saveText(t *testing.T, store *Store, id, by, field, text, base string) (*TextConflictError, error) {
	t.Helper()
	p := Patch{By: by}
	if field == TextTitle {
		p.Title = &text
	} else {
		p.Body = &text
	}
	if base != "" {
		p.BaseVersions = map[string]string{field: base}
	}
	_, err := store.Update(t.Context(), id, p)
	var conflict *TextConflictError
	errors.As(err, &conflict)
	return conflict, err
}

func TestAStaleTextIsRefusedWithTheStoredOne(t *testing.T) {
	store := newTestStore(t)
	for field, theirs := range map[string]string{TextTitle: "Export to XLSX", TextBody: "Their plan."} {
		tk := textTask(t, store)
		base := tk.Versions[field].Version
		if base == "" {
			t.Fatalf("Get gives no version of the %s: %+v", field, tk.Versions)
		}
		if _, err := saveText(t, store, tk.ID, "ana@example.com", field, theirs, base); err != nil {
			t.Fatalf("%s: the first save: %v", field, err)
		}
		conflict, err := saveText(t, store, tk.ID, "luis@example.com", field, "mine", base)
		if !errors.Is(err, ErrTextChanged) || conflict == nil || len(conflict.Conflicts) != 1 {
			t.Fatalf("%s: the stale save = %v (%+v), want ErrTextChanged with the conflict", field, err, conflict)
		}
		got := conflict.Conflicts[0]
		now, err := store.Get(t.Context(), tk.ID)
		if err != nil {
			t.Fatal(err)
		}
		if got.Field != field || got.Current != theirs || got.ChangedBy != "ana@example.com" || got.ChangedAt == nil ||
			got.Version != now.Versions[field].Version {
			t.Errorf("%s: conflict = %+v, stored version %+v", field, got, now.Versions[field])
		}
		if stored := map[string]string{TextTitle: now.Title, TextBody: now.Body}[field]; stored != theirs {
			t.Errorf("%s: the refused save left %q", field, stored)
		}
		if _, err := saveText(t, store, tk.ID, "luis@example.com", field, "mine", got.Version); err != nil {
			t.Errorf("%s: saving over the version of the conflict: %v", field, err)
		}
	}
}

func TestSavesOfDifferentFieldsDoNotConflict(t *testing.T) {
	store := newTestStore(t)
	tk := textTask(t, store)
	if _, err := saveText(t, store, tk.ID, "ana@example.com", TextBody, "Their plan.", tk.Versions[TextBody].Version); err != nil {
		t.Fatal(err)
	}
	title, priority := "Export to XLSX", "high"
	both := map[string]string{TextTitle: tk.Versions[TextTitle].Version, TextBody: tk.Versions[TextBody].Version}
	if _, err := store.Update(t.Context(), tk.ID, Patch{Title: &title, Priority: &priority, BaseVersions: both}); err != nil {
		t.Errorf("the title was refused for a change of the body: %v", err)
	}
}

func TestASaveWithNoVersionOverwrites(t *testing.T) {
	store := newTestStore(t)
	tk := textTask(t, store)
	for _, text := range []string{"Their plan.", "Another plan."} {
		if _, err := saveText(t, store, tk.ID, "agent:dev", TextBody, text, ""); err != nil {
			t.Errorf("a save with no version was refused: %v", err)
		}
	}
}

func TestAStaleSaveOfTheStoredTextIsNotAConflict(t *testing.T) {
	store := newTestStore(t)
	tk := textTask(t, store)
	base := tk.Versions[TextBody].Version
	for range 2 {
		if _, err := saveText(t, store, tk.ID, "ana@example.com", TextBody, "Their plan.", base); err != nil {
			t.Errorf("the repeated save was refused: %v", err)
		}
	}
}

func TestAnAuthorIsNamedOnlyForTheTextItWrote(t *testing.T) {
	store := newTestStore(t)
	tk := textTask(t, store)
	if v := tk.Versions[TextBody]; v.By != "" || v.At != nil {
		t.Errorf("nobody edited the text yet, got %+v", v)
	}
	if _, err := saveText(t, store, tk.ID, "ana@example.com", TextBody, "Her plan.", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := store.db.ExecContext(t.Context(), store.rb(`UPDATE tasks SET body = ? WHERE id = ?`), "An older daemon's plan.", tk.ID); err != nil {
		t.Fatal(err)
	}
	now, err := store.Get(t.Context(), tk.ID)
	if err != nil {
		t.Fatal(err)
	}
	if v := now.Versions[TextBody]; v.By != "" || v.Version == tk.Versions[TextBody].Version {
		t.Errorf("version after an unrecorded write = %+v, want a new one with no author", v)
	}
}

func TestOfSavesFromTheSameVersionOnlyOneWins(t *testing.T) {
	store := newTestStore(t)
	tk := textTask(t, store)
	base := tk.Versions[TextBody].Version
	const writers = 8
	errs := make([]error, writers)
	var wg sync.WaitGroup
	for i := range writers {
		wg.Go(func() {
			text := fmt.Sprintf("plan %d", i)
			_, errs[i] = store.Update(t.Context(), tk.ID, Patch{Body: &text, BaseVersions: map[string]string{TextBody: base}})
		})
	}
	wg.Wait()
	won := 0
	for _, err := range errs {
		switch {
		case err == nil:
			won++
		case !errors.Is(err, ErrTextChanged):
			t.Errorf("a losing save = %v, want ErrTextChanged", err)
		}
	}
	if won != 1 {
		t.Errorf("%d saves from one version went through, want 1", won)
	}
}

func TestEditBodyAppliesEveryConcurrentEdit(t *testing.T) {
	store := newTestStore(t)
	tk := textTask(t, store)
	const writers = 8
	var wg sync.WaitGroup
	for i := range writers {
		wg.Go(func() {
			if _, err := store.EditBody(t.Context(), tk.ID, "agent:dev", func(body string) (string, error) {
				return fmt.Sprintf("%s\nline %d.", body, i), nil
			}); err != nil {
				t.Errorf("edit %d: %v", i, err)
			}
		})
	}
	wg.Wait()
	now, err := store.Get(t.Context(), tk.ID)
	if err != nil {
		t.Fatal(err)
	}
	for i := range writers {
		if !strings.Contains(now.Body, fmt.Sprintf("line %d.", i)) {
			t.Errorf("line %d was lost: %q", i, now.Body)
		}
	}
	if by := now.Versions[TextBody].By; by != "agent:dev" {
		t.Errorf("author of the last edit = %q", by)
	}
}

func TestWritingTheCriteriaChangesTheVersionOfTheBody(t *testing.T) {
	store := newTestStore(t)
	tk := textTask(t, store)
	if _, err := store.SetCriteria(t.Context(), tk.ID, "agent:planner", []CriterionInput{{Key: "AC-1", Text: "The file opens."}}); err != nil {
		t.Fatal(err)
	}
	conflict, err := saveText(t, store, tk.ID, "ana@example.com", TextBody, "My plan.", tk.Versions[TextBody].Version)
	if !errors.Is(err, ErrTextChanged) || conflict == nil || conflict.Conflicts[0].ChangedBy != "agent:planner" {
		t.Errorf("a save over the new criteria = %v (%+v), want the conflict of agent:planner", err, conflict)
	}
}

func TestTheAnswerOfASaveCarriesItsOwnTextAndNotALaterOne(t *testing.T) {
	store := newTestStore(t)
	tk := textTask(t, store)
	mine, theirs := "My plan.", "A later plan."
	written, err := store.Update(t.Context(), tk.ID, Patch{Body: &mine})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = store.Update(t.Context(), tk.ID, Patch{Body: &theirs}); err != nil {
		t.Fatal(err)
	}
	full, err := store.Get(t.Context(), tk.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err = store.AnswerWith(t.Context(), full, written); err != nil {
		t.Fatal(err)
	}
	if full.Body != mine {
		t.Errorf("body = %q, want the one this save wrote", full.Body)
	}
	if _, err = saveText(t, store, tk.ID, "ana@example.com", TextBody, "Next.", full.Versions[TextBody].Version); !errors.Is(err, ErrTextChanged) {
		t.Errorf("saving from the answered version = %v, want the conflict with the later save", err)
	}
}

func TestAnUnknownFieldHasNoVersion(t *testing.T) {
	store := newTestStore(t)
	tk := textTask(t, store)
	title := "New"
	_, err := store.Update(t.Context(), tk.ID, Patch{Title: &title, BaseVersions: map[string]string{"tags": "x"}})
	if !errors.Is(err, ErrInvalid) {
		t.Errorf("a version of the tags = %v, want ErrInvalid", err)
	}
}
