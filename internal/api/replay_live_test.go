package api

import (
	"bytes"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/evidence"
)

type replayRig struct {
	srv             *Server
	h               http.Handler
	base, token     string
	batch, run, key string
	stranger        string
}

func newReplayRig(t *testing.T) *replayRig {
	t.Helper()
	srv, h, store := evidenceServer(t)
	token, ws := registerUserInWorkspace(t, h, "qa@example.com", "QA", "")
	env := decode[evidence.Environment](t, postJSONAuth(t, h, "/evidence/environments", token,
		map[string]any{"name": "Staging", "base_url": "https://staging.example.com"}))
	postJSONAuth(t, h, "/evidence/cases", token, map[string]any{"title": "Login works", "take": rawTake()})
	batch := decode[evidence.Batch](t, postJSONAuth(t, h, "/evidence/runs", token, map[string]any{"environment_id": env.ID}))
	if ok, err := store.StartBatch(t.Context(), batch.ID, "test-runner"); !ok || err != nil {
		t.Fatalf("start: %v %v", ok, err)
	}
	mint := func(b string) string {
		k, _, err := srv.authStore.MintRunKey(t.Context(), auth.RunScope{Agent: evidence.RunnerAgentPrefix + b, Stage: evidence.RunnerStage}, ws, time.Hour)
		if err != nil {
			t.Fatal(err)
		}
		return k
	}
	rig := &replayRig{srv: srv, h: h, token: token, batch: batch.ID, key: mint(batch.ID), stranger: mint("other")}
	job := decode[evidence.Job](t, keyRequest(t, h, http.MethodPost, "/evidence/jobs/"+batch.ID+"/next", rig.key, []byte(`{}`), "application/json"))
	rig.run = job.Run.ID
	daemon := httptest.NewServer(h)
	t.Cleanup(daemon.Close)
	rig.base = daemon.URL
	return rig
}

func rawTake() any {
	return map[string]any{"version": 1, "title": "Login", "base_url": "https://app.example.com", "steps": []any{map[string]any{"kind": "navigate", "url": "/"}}}
}

func (rig *replayRig) livePath() string {
	return "/evidence/jobs/" + rig.batch + "/runs/" + rig.run + "/live"
}

func (rig *replayRig) film(t *testing.T) (*io.PipeWriter, <-chan int) {
	t.Helper()
	pr, pw := io.Pipe()
	req, _ := http.NewRequestWithContext(t.Context(), http.MethodPost, rig.base+rig.livePath(), pr)
	req.Header.Set("X-API-Key", rig.key)
	status := make(chan int, 1)
	go func() {
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			status <- 0
			return
		}
		resp.Body.Close()
		status <- resp.StatusCode
	}()
	t.Cleanup(func() { _ = pw.Close() })
	return pw, status
}

func TestReplayIsWatchedWhileItRuns(t *testing.T) {
	rig := newReplayRig(t)
	pw, status := rig.film(t)
	send := func(line string) {
		if _, err := io.WriteString(pw, line+"\n"); err != nil {
			t.Fatal(err)
		}
	}
	send(`{"event":"film","data":{"state":"started","total":2}}`)

	resp, rd, done := openLiveStream(t, rig.base, "/evidence/batches/"+rig.batch+"/live", rig.token)
	defer done()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("watch: %d", resp.StatusCode)
	}
	readUntil(t, rd, `data: {"state":"started","total":2}`)
	send(`{"event":"film_step","data":{"index":1,"label":"I press play"}}`)
	readUntil(t, rd, `"label":"I press play"`)
	send(`{"event":"evil","data":{"x":1}}`)
	send(`{"event":"frame","data":"AAAA\n\nevent: evil"}`)
	big := strings.Repeat("A", 3<<20)
	send(`{"event":"frame","data":"` + big + `"}`)
	send(`{"event":"frame","data":"` + big + `"}`)
	send(`{"event":"frame","data":"BBBB"}`)
	if seen := readUntil(t, rd, "data: BBBB"); strings.Contains(seen, "evil") {
		t.Error("an unknown event or a frame with text in it reached the viewer")
	}
	_ = pw.Close()
	readUntil(t, rd, `{"state":"ended"}`)
	if got := <-status; got != http.StatusNoContent {
		t.Errorf("runner's request = %d", got)
	}
}

func TestReplayLiveIsForItsWorkspaceAndItsRunner(t *testing.T) {
	rig := newReplayRig(t)
	other, _ := registerUserInWorkspace(t, rig.h, "eve@example.com", "Eve", "")
	if w := getJSON(t, rig.h, "/evidence/batches/"+rig.batch+"/live", other); w.Code != http.StatusNotFound {
		t.Errorf("another workspace watched the replay: %d", w.Code)
	}
	if w := keyRequest(t, rig.h, http.MethodPost, rig.livePath(), rig.stranger, nil, ""); w.Code != http.StatusForbidden {
		t.Errorf("another batch's runner: %d", w.Code)
	}
	if w := keyRequest(t, rig.h, http.MethodPost, strings.Replace(rig.livePath(), rig.run, "nope", 1), rig.key, nil, ""); w.Code != http.StatusNotFound {
		t.Errorf("a run of another batch: %d", w.Code)
	}
}

func TestReplayHubForgetsABatchNobodyFilmsNorWatches(t *testing.T) {
	var h replayHub
	_, stop := h.watch("b")
	h.begin("b", "r1")
	h.publish("b", "old", replayMsg{"nav", []byte(`{}`)})
	if len(h.feeds["b"].last) != 0 {
		t.Error("an event of another run was kept")
	}
	h.end("b", "r1")
	stop()
	if len(h.feeds) != 0 {
		t.Errorf("feeds = %v", h.feeds)
	}
}

func TestRunnerUploadsAVideoPastTheJSONLimit(t *testing.T) {
	rig := newReplayRig(t)
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	_ = mw.WriteField("kind", "video")
	fw, _ := mw.CreateFormFile("file", "take.mp4")
	_, _ = fw.Write(make([]byte, 6<<20))
	_ = mw.Close()
	w := keyRequest(t, rig.h, http.MethodPost, "/evidence/jobs/"+rig.batch+"/runs/"+rig.run+"/artifacts", rig.key, buf.Bytes(), mw.FormDataContentType())
	if w.Code != http.StatusCreated {
		t.Fatalf("a 6 MB video = %d %s", w.Code, w.Body)
	}
}
