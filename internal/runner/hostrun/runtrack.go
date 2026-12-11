package hostrun

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/fsx"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/runner"
)

// Claude Code runs every Bash command as a new session leader, so a background server leaves the
// run's process group at once; the tracker keeps it by its parent.
var trackEvery = 500 * time.Millisecond

const trackSaveEvery = time.Second

const activeDir = "active"

type runRecord struct {
	Job     string    `json:"job"`
	Kind    string    `json:"kind"`
	Root    string    `json:"root"`
	Leader  procRef   `json:"leader"`
	Started time.Time `json:"started"`
	Members []procRef `json:"members"`
}

type procRef struct {
	PID   int    `json:"pid"`
	Start int64  `json:"start"`
	Comm  string `json:"comm,omitempty"`
}

func refOf(p procInfo) procRef { return procRef{PID: p.PID, Start: p.Start, Comm: p.Comm} }

type runTracker struct {
	procs     procOS
	every     time.Duration
	file      string
	job       string
	root      string
	self      int
	selfGroup int
	skip      func(procInfo) bool

	mu      sync.Mutex
	rec     runRecord
	leader  procInfo
	members map[procKey]procInfo
	alive   map[procKey]procInfo
	checked map[procKey]bool
	dirty   bool
	saved   time.Time

	stopOnce sync.Once
	stop     chan struct{}
	done     chan struct{}
}

func newRunTracker(procs procOS, job, kind, root, file string, leaderPID int) *runTracker {
	leader, ok := procs.lookup(leaderPID)
	if !ok {
		leader = procInfo{PID: leaderPID}
	}
	t := &runTracker{
		procs: procs, every: trackEvery, file: file, job: job, root: root,
		self: os.Getpid(), selfGroup: ownGroup(),
		rec:     runRecord{Job: job, Kind: kind, Root: root, Leader: refOf(leader), Started: time.Now().UTC()},
		leader:  leader,
		members: map[procKey]procInfo{leader.key(): leader},
		alive:   map[procKey]procInfo{},
		checked: map[procKey]bool{},
		dirty:   true,
		stop:    make(chan struct{}),
		done:    make(chan struct{}),
	}
	return t
}

func newLeftoverTracker(procs procOS, rec runRecord, file string, markRoot bool, skip func(procInfo) bool) *runTracker {
	leader := procInfo{PID: rec.Leader.PID, Start: rec.Leader.Start, Comm: rec.Leader.Comm}
	root := rec.Root
	if !markRoot {
		root = ""
	}
	t := &runTracker{
		procs: procs, every: trackEvery, file: file, job: rec.Job, root: root,
		self: os.Getpid(), selfGroup: ownGroup(), skip: skip,
		rec: rec, leader: leader,
		members: map[procKey]procInfo{},
		alive:   map[procKey]procInfo{},
		checked: map[procKey]bool{},
		stop:    make(chan struct{}),
		done:    make(chan struct{}),
	}
	if leader.PID > 0 {
		t.members[leader.key()] = leader
	}
	for _, m := range rec.Members {
		if m.PID > 1 {
			t.members[procKey{PID: m.PID, Start: m.Start}] = procInfo{PID: m.PID, Start: m.Start, Comm: m.Comm}
		}
	}
	return t
}

func (t *runTracker) memberKeys() []procKey {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := make([]procKey, 0, len(t.members))
	for k := range t.members {
		out = append(out, k)
	}
	return out
}

func (t *runTracker) start() {
	forks := t.forkWatch()
	go func() {
		defer close(t.done)
		var forked <-chan struct{}
		if forks != nil {
			defer forks.close()
			forked = forks.events()
		}
		tick := time.NewTicker(t.every)
		defer tick.Stop()
		for {
			t.refresh(false)
			t.watchForks(forks)
			t.mu.Lock()
			if time.Since(t.saved) >= trackSaveEvery {
				t.saveLocked()
			}
			t.mu.Unlock()
			select {
			case <-t.stop:
				return
			case <-tick.C:
			case <-forked:
			}
		}
	}()
}

func (t *runTracker) forkWatch() forkWatch {
	if t.procs.forks == nil {
		return nil
	}
	w, err := t.procs.forks()
	if err != nil {
		if !errors.Is(err, errors.ErrUnsupported) {
			logx.Warn(err, "hostrun.log.fork_watch_failed", "job", t.job, "every", t.every)
		}
		return nil
	}
	return w
}

const forkRereads = 5

func (t *runTracker) watchForks(forks forkWatch) {
	if forks == nil {
		return
	}
	for range forkRereads {
		if forks.sync(t.Members()) == 0 {
			return
		}
		t.refresh(false)
	}
}

func (t *runTracker) halt() {
	t.stopOnce.Do(func() { close(t.stop) })
	<-t.done
	t.save()
}

func (t *runTracker) refresh(markers bool) {
	procs, err := t.procs.list()
	if err != nil {
		logx.Warn(err, "hostrun.log.proc_list_failed", "job", t.job)
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.adopt(procs)
	if t.scanMarkers(procs, markers) {
		t.adopt(procs)
	}
	t.prune(procs)
}

func (t *runTracker) candidate(p procInfo) bool {
	if p.key() == t.leader.key() && p.PID > 0 {
		return true
	}
	if p.PID <= 1 || p.PID == t.self || p.PPID == t.self || p.Start < t.leader.Start {
		return false
	}
	return t.skip == nil || !t.skip(p)
}

func (t *runTracker) adopt(procs []procInfo) {
	byPID := make(map[int]procInfo, len(procs))
	for _, p := range procs {
		byPID[p.PID] = p
	}
	for grew := true; grew; {
		grew = false
		for _, p := range procs {
			k := p.key()
			if _, ok := t.members[k]; ok {
				t.members[k] = p
				continue
			}
			if p.Zombie && !t.childOfMember(p, byPID) {
				continue
			}
			if t.candidate(p) && t.related(p, byPID) {
				t.members[k] = p
				t.dirty, grew = true, true
			}
		}
	}
}

func (t *runTracker) related(p procInfo, byPID map[int]procInfo) bool {
	return t.childOfMember(p, byPID) || t.leads(p.PGID, byPID) || (p.SID > 0 && t.leads(p.SID, byPID))
}

func (t *runTracker) childOfMember(p procInfo, byPID map[int]procInfo) bool {
	parent, ok := byPID[p.PPID]
	if !ok || p.PPID <= 1 {
		return false
	}
	_, member := t.members[parent.key()]
	return member
}

func (t *runTracker) leads(id int, byPID map[int]procInfo) bool {
	if id <= 1 || id == t.selfGroup {
		return false
	}
	if cur, ok := byPID[id]; ok {
		_, member := t.members[cur.key()]
		return member
	}
	for k := range t.members {
		if k.PID == id {
			return true
		}
	}
	return false
}

func (t *runTracker) scanMarkers(procs []procInfo, all bool) bool {
	added := false
	for _, p := range procs {
		k := p.key()
		if _, ok := t.members[k]; ok || p.Zombie || !t.candidate(p) {
			continue
		}
		if !all {
			if t.checked[k] {
				continue
			}
			t.checked[k] = true
		}
		if t.marked(p.PID) {
			t.members[k] = p
			t.dirty, added = true, true
		}
	}
	return added
}

func (t *runTracker) marked(pid int) bool {
	env, err := t.procs.env(pid)
	if err != nil {
		return false
	}
	return (t.job != "" && envHas(env, runner.RunIDEnv, t.job)) || (t.root != "" && envHas(env, "OCTOPUS_ROOT", t.root))
}

func (t *runTracker) prune(procs []procInfo) {
	seen := make(map[procKey]bool, len(procs))
	groups := map[int]bool{}
	for _, p := range procs {
		seen[p.key()] = true
		if !p.Zombie {
			groups[p.PGID], groups[p.SID] = true, true
		}
	}
	clear(t.alive)
	for k, m := range t.members {
		switch {
		case seen[k] && !m.Zombie:
			t.alive[k] = m
		case k == t.leader.key() || groups[k.PID]:
			// Its pid still names a live group or session whose processes are still to be adopted.
		default:
			delete(t.members, k)
			t.dirty = true
		}
	}
	for k := range t.checked {
		if !seen[k] {
			delete(t.checked, k)
		}
	}
}

func (t *runTracker) Members() []procInfo {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := make([]procInfo, 0, len(t.alive))
	for _, m := range t.alive {
		out = append(out, m)
	}
	slices.SortFunc(out, func(a, b procInfo) int { return a.PID - b.PID })
	return out
}

func (t *runTracker) Snapshot() runRecord {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.snapshotLocked()
}

func (t *runTracker) snapshotLocked() runRecord {
	rec := t.rec
	rec.Members = make([]procRef, 0, len(t.members))
	for _, m := range t.members {
		rec.Members = append(rec.Members, refOf(m))
	}
	slices.SortFunc(rec.Members, func(a, b procRef) int { return a.PID - b.PID })
	return rec
}

func (t *runTracker) save() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.saveLocked()
}

func (t *runTracker) saveLocked() {
	if t.file == "" || !t.dirty {
		return
	}
	t.saved = time.Now()
	b, err := json.Marshal(t.snapshotLocked())
	if err == nil {
		err = os.MkdirAll(filepath.Dir(t.file), 0o700)
	}
	if err == nil {
		err = fsx.WriteFile(t.file, b, 0o600)
	}
	if err != nil {
		logx.Warn(apperr.Wrap(err, "hostrun.errors.track_save", "path", t.file), "hostrun.log.track_save_failed", "job", t.job)
		return
	}
	t.dirty = false
}

func (t *runTracker) removeRecord() {
	if t.file == "" {
		return
	}
	if err := os.Remove(t.file); err != nil && !os.IsNotExist(err) {
		logx.Warn(err, "hostrun.log.remove_failed", "path", t.file)
	}
}

func survivorList(left []procInfo) string {
	parts := make([]string, 0, len(left))
	for _, p := range left {
		parts = append(parts, strconv.Itoa(p.PID)+" ("+logx.Safe(p.Comm)+")")
	}
	return strings.Join(parts, ", ")
}
