package chatruntime

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sync"

	"github.com/MisterDonnuts/thulu/internal/engine"
	"github.com/MisterDonnuts/thulu/internal/logx"
)

const liveTurnMaxBytes = 8 << 20

const liveLineMaxBytes = 256 << 10

type liveTurn struct {
	mu        sync.Mutex
	lines     []string
	bytes     int
	truncated bool
	done      bool
	wake      chan struct{}
	file      *os.File
}

func (t *liveTurn) add(line string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.done {
		return
	}
	if t.file != nil {
		if _, err := t.file.WriteString(line + "\n"); err != nil {
			logx.Warn(err, "chatruntime.log.transcript_write")
			_ = t.file.Close()
			t.file = nil
		}
	}
	if len(line) > liveLineMaxBytes {
		return
	}
	if t.bytes+len(line) > liveTurnMaxBytes {
		t.truncated = true
		return
	}
	t.lines = append(t.lines, line)
	t.bytes += len(line)
	close(t.wake)
	t.wake = make(chan struct{})
}

func (t *liveTurn) reset() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.lines, t.bytes, t.truncated = nil, 0, false
	if t.file != nil {
		logx.Warn(t.file.Truncate(0), "chatruntime.log.transcript_write")
		_, err := t.file.Seek(0, 0)
		logx.Warn(err, "chatruntime.log.transcript_write")
	}
}

func (t *liveTurn) finish() {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.done {
		return
	}
	t.done = true
	if t.file != nil {
		logx.Warn(t.file.Close(), "chatruntime.log.transcript_write")
		t.file = nil
	}
	close(t.wake)
}

func (t *liveTurn) next(from int) (lines []string, done bool, wake <-chan struct{}) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if from < len(t.lines) {
		lines = t.lines[from:len(t.lines):len(t.lines)]
	}
	return lines, t.done, t.wake
}

type liveTurns struct {
	mu sync.Mutex
	m  map[string]*liveTurn
}

func turnKey(chatID, turnID string) string { return chatID + "/" + turnID }

// validID keeps ids that reach a file path to one plain path element.
func validID(id string) bool {
	return id != "" && id != "." && id != ".." && filepath.Base(id) == id
}

func (m *Manager) TranscriptPath(chatID, turnID string) string {
	if m.dataDir == "" || !validID(chatID) || !validID(turnID) {
		return ""
	}
	return filepath.Join(m.dataDir, "chats", chatID, "turns", turnID+".jsonl")
}

// Opens the turn before its container exists, so a viewer that subscribes while the container
// starts waits for the first line instead of seeing the turn end.
func (m *Manager) BeginLive(chatID, turnID string) {
	t := &liveTurn{wake: make(chan struct{})}
	if path := m.TranscriptPath(chatID, turnID); path != "" {
		if err := os.MkdirAll(filepath.Dir(path), 0o750); err == nil {
			f, ferr := os.OpenFile(filepath.Clean(path), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
			logx.Warn(ferr, "chatruntime.log.transcript_write")
			if ferr == nil {
				t.file = f
			}
		} else {
			logx.Warn(err, "chatruntime.log.transcript_write")
		}
	}
	m.live.mu.Lock()
	if m.live.m == nil {
		m.live.m = map[string]*liveTurn{}
	}
	if old := m.live.m[turnKey(chatID, turnID)]; old != nil {
		old.finish()
	}
	m.live.m[turnKey(chatID, turnID)] = t
	m.live.mu.Unlock()
}

func (m *Manager) liveTurn(chatID, turnID string) *liveTurn {
	m.live.mu.Lock()
	defer m.live.mu.Unlock()
	return m.live.m[turnKey(chatID, turnID)]
}

func (m *Manager) EndLive(chatID, turnID string) {
	m.live.mu.Lock()
	t := m.live.m[turnKey(chatID, turnID)]
	delete(m.live.m, turnKey(chatID, turnID))
	m.live.mu.Unlock()
	if t != nil {
		t.finish()
	}
}

func (m *Manager) FollowTurn(ctx context.Context, chatID, turnID string, emit func(line string) bool) {
	if t := m.liveTurn(chatID, turnID); t != nil {
		followLive(ctx, t, emit)
		return
	}
	lines, err := m.Transcript(chatID, turnID)
	if err != nil {
		return
	}
	for _, l := range lines {
		if ctx.Err() != nil || !emit(l) {
			return
		}
	}
}

func followLive(ctx context.Context, t *liveTurn, emit func(line string) bool) {
	from := 0
	for {
		lines, done, wake := t.next(from)
		for _, l := range lines {
			if !emit(l) {
				return
			}
		}
		from += len(lines)
		if done {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-wake:
		}
	}
}

func (m *Manager) Transcript(chatID, turnID string) ([]string, error) {
	path := m.TranscriptPath(chatID, turnID)
	if path == "" {
		return nil, fs.ErrNotExist
	}
	raw, err := os.ReadFile(filepath.Clean(path))
	if err != nil {
		return nil, err
	}
	var out []string
	sc := bufio.NewScanner(bytes.NewReader(raw))
	sc.Buffer(make([]byte, 0, 64<<10), 16<<20)
	for sc.Scan() {
		if line := sc.Text(); line != "" {
			out = append(out, line)
		}
	}
	if err := sc.Err(); err != nil && !errors.Is(err, bufio.ErrTooLong) {
		return out, err
	}
	return out, nil
}

type lineWriter struct {
	sink func(line string)
	buf  []byte
	n    int
}

func (w *lineWriter) Write(p []byte) (int, error) {
	w.feed(p)
	return len(p), nil
}

func (w *lineWriter) feed(p []byte) {
	w.n += len(p)
	w.buf = append(w.buf, p...)
	for {
		i := bytes.IndexByte(w.buf, '\n')
		if i < 0 {
			break
		}
		line := bytes.TrimRight(w.buf[:i], "\r")
		if len(line) > 0 {
			w.sink(string(line))
		}
		w.buf = w.buf[i+1:]
	}
}

// The parser drains the pipe to its end, so a write fails only once close ran.
type turnFeed struct {
	live   *liveTurn
	pw     *io.PipeWriter
	parsed chan *TurnResult
	failed bool
}

func newTurnFeed(live *liveTurn, eng engine.Engine) *turnFeed {
	pr, pw := io.Pipe()
	f := &turnFeed{live: live, pw: pw, parsed: make(chan *TurnResult, 1)}
	go func() {
		res := collectTurn(eng.ParseStream(pr))
		// A parser that stops before the end must not leave the writer blocked.
		if _, err := io.Copy(io.Discard, pr); err != nil {
			logx.Warn(err, "chatruntime.log.turn_parse_drain")
		}
		f.parsed <- res
	}()
	return f
}

func (f *turnFeed) line(line string) {
	if f.live != nil {
		f.live.add(line)
	}
	if f.failed {
		return
	}
	if _, err := io.WriteString(f.pw, line+"\n"); err != nil {
		f.failed = true
		logx.Warn(err, "chatruntime.log.turn_parse_feed")
	}
}

func (f *turnFeed) close() *TurnResult {
	logx.Warn(f.pw.Close(), "chatruntime.log.turn_parse_feed")
	return <-f.parsed
}

func (w *lineWriter) Flush() {
	if line := bytes.TrimSpace(w.buf); len(line) > 0 {
		w.sink(string(line))
	}
	w.buf = nil
}
