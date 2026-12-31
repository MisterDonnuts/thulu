package settings

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sync"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/revision"
	"github.com/MisterDonnuts/thulu/internal/testpg"
	"github.com/MisterDonnuts/thulu/internal/types"
)

func TestConcurrentPriorityChangesAllStay(t *testing.T) {
	s := newTestStore(t)
	const writers = 8
	before := SandboxPriorities{"start": 0}
	for i := range writers {
		before[fmt.Sprintf("old%d", i)] = 10
	}
	if err := s.SetSandboxPriorities(t.Context(), before); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for i := range writers {
		wg.Go(func() {
			board := []types.StageInfo{{ID: types.Stage(fmt.Sprintf("new%d", i)), Position: 10}}
			if _, err := s.AddStagePriorities(t.Context(), board); err != nil {
				t.Errorf("add %d: %v", i, err)
			}
		})
		wg.Go(func() {
			if err := s.DropStagePriority(t.Context(), fmt.Sprintf("old%d", i), func() bool { return false }); err != nil {
				t.Errorf("drop %d: %v", i, err)
			}
		})
	}
	wg.Wait()
	got, err := s.SandboxPriorities(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	for i := range writers {
		if _, ok := got[fmt.Sprintf("new%d", i)]; !ok {
			t.Errorf("the weight of new%d was lost: %v", i, got)
		}
		if _, ok := got[fmt.Sprintf("old%d", i)]; ok {
			t.Errorf("the weight of old%d came back: %v", i, got)
		}
	}
}

func TestDropStagePriorityKeepsAStageStillInUse(t *testing.T) {
	s := newTestStore(t)
	if err := s.DropStagePriority(t.Context(), "work", func() bool { return true }); err != nil {
		t.Fatal(err)
	}
	if got, err := s.SandboxPriorities(t.Context()); err != nil || got["work"] != 10 {
		t.Errorf("work = %v, %v; want its weight kept", got, err)
	}
}

func TestAStageAddedBeforeTheSeedKeepsTheOtherWeights(t *testing.T) {
	s, err := NewStore(testpg.New(t))
	if err != nil {
		t.Fatal(err)
	}
	s.SetStageBoard(func() []types.StageInfo { return testBoard })
	if _, err := s.AddStagePriorities(t.Context(), []types.StageInfo{{ID: "extra", Position: 10}}); err != nil {
		t.Fatal(err)
	}
	if got, err := s.SandboxPriorities(t.Context()); err != nil || got["extra"] != 10 || got["work"] != 10 {
		t.Errorf("priorities = %v, %v; want the board's weights and the new one", got, err)
	}
}

func TestAStaleSettingIsRefusedWithTheStoredValue(t *testing.T) {
	s := newTestStore(t)
	read, err := s.GetRaw(t.Context(), SandboxPrioritiesKey)
	if err != nil {
		t.Fatal(err)
	}
	base := map[string]string{SandboxPrioritiesKey: revision.Of(read)}
	if _, err = s.AddStagePriorities(t.Context(), []types.StageInfo{{ID: "extra", Position: 10}}); err != nil {
		t.Fatal(err)
	}
	mine := map[string]string{SandboxPrioritiesKey: `{"work":99}`, SandboxMaxKey: "9"}
	err = s.PutRawManyFrom(t.Context(), mine, base)
	var stale *ConflictError
	if !errors.Is(err, ErrChanged) || !errors.As(err, &stale) || len(stale.Conflicts) != 1 {
		t.Fatalf("the stale save = %v, want ErrChanged with the conflict", err)
	}
	now, err := s.GetRaw(t.Context(), SandboxPrioritiesKey)
	if err != nil {
		t.Fatal(err)
	}
	if got := stale.Conflicts[0]; got.Setting != SandboxPrioritiesKey || string(got.Current) != now || got.Version != revision.Of(now) {
		t.Errorf("conflict = %+v, stored %s", got, now)
	}
	var stored SandboxPriorities
	if err := json.Unmarshal([]byte(now), &stored); err != nil || stored["extra"] != 10 || stored["work"] == 99 {
		t.Errorf("the refused save left %v, %v", stored, err)
	}
	if n, err := s.SandboxMax(t.Context()); err != nil || n == 9 {
		t.Errorf("sandbox.max = %d, %v; the refused save wrote its other key", n, err)
	}

	base[SandboxPrioritiesKey] = stale.Conflicts[0].Version
	if err := s.PutRawManyFrom(t.Context(), mine, base); err != nil {
		t.Errorf("saving over the version of the conflict: %v", err)
	}
	if err := s.PutRawMany(t.Context(), map[string]string{SandboxPrioritiesKey: `{"work":1}`}); err != nil {
		t.Errorf("a save with no version was refused: %v", err)
	}
}

func TestTheVersionOfOneSettingDoesNotGuardAnother(t *testing.T) {
	s := newTestStore(t)
	base := map[string]string{SandboxPrioritiesKey: revision.Of("{}")}
	if err := s.PutRawManyFrom(t.Context(), map[string]string{SandboxMaxKey: "4"}, base); err != nil {
		t.Errorf("sandbox.max was refused for a change of the priorities: %v", err)
	}
}

func TestOfSavesOfASettingFromTheSameVersionOnlyOneWins(t *testing.T) {
	s := newTestStore(t)
	read, err := s.GetRaw(t.Context(), SandboxPrioritiesKey)
	if err != nil {
		t.Fatal(err)
	}
	const writers = 8
	errs := make([]error, writers)
	var wg sync.WaitGroup
	for i := range writers {
		wg.Go(func() {
			errs[i] = s.PutRawManyFrom(t.Context(),
				map[string]string{SandboxPrioritiesKey: fmt.Sprintf(`{"work":%d}`, 100+i), SandboxMaxKey: "4"},
				map[string]string{SandboxPrioritiesKey: revision.Of(read)})
		})
	}
	wg.Wait()
	refused := slices.DeleteFunc(slices.Clone(errs), func(err error) bool { return !errors.Is(err, ErrChanged) })
	if len(refused) != writers-1 || !slices.Contains(errs, nil) {
		t.Errorf("results = %v, want one save and %d conflicts", errs, writers-1)
	}
}
