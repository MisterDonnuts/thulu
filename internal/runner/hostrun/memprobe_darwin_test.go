package hostrun

import (
	"context"
	"errors"
	"os"
	"syscall"
	"testing"
)

func TestRusageMemoryReadsTheProcessWithoutStartingOne(t *testing.T) {
	resident, footprint, err := rusageMemory(os.Getpid())
	if err != nil {
		t.Fatalf("rusageMemory(self): %v", err)
	}
	if resident <= 0 || footprint <= 0 {
		t.Fatalf("resident %d KB, footprint %d KB; want both above 0", resident, footprint)
	}
	if _, _, err := rusageMemory(1 << 30); !errors.Is(err, syscall.ESRCH) {
		t.Fatalf("a pid that does not exist: err %v, want ESRCH", err)
	}
}

func TestDarwinSamplerTakesTheLargerOfResidentAndFootprint(t *testing.T) {
	prev := procMemory
	t.Cleanup(func() { procMemory = prev })
	procMemory = func(pid int) (int64, int64, error) {
		switch pid {
		case 10:
			return 200, 900, nil // compressed pages: the footprint is larger
		case 11:
			return 600, 300, nil // shared pages: the resident size is larger
		case 12:
			return 0, 0, syscall.ESRCH // ended since the list
		}
		return 0, 0, syscall.EPERM
	}
	s := newHostSampler().(*darwinSampler)
	a, b, gone := procInfo{PID: 10, Start: 1}, procInfo{PID: 11, Start: 2}, procInfo{PID: 12, Start: 3}
	held := s.sample(context.Background(), []procInfo{a, b, gone})
	if held[a.key()] != 900 || held[b.key()] != 600 {
		t.Fatalf("held %v; want 900 KB for pid 10 and 600 KB for pid 11", held)
	}
	if _, ok := held[gone.key()]; ok {
		t.Fatalf("held %v; a process that ended counts nothing", held)
	}
}
