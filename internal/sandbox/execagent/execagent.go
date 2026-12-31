package execagent

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

type ExecRequest struct {
	Command    []string          `json:"command"`
	Cwd        string            `json:"cwd,omitempty"`
	Env        map[string]string `json:"env,omitempty"`
	TimeoutMs  int               `json:"timeout_ms,omitempty"`
	Stdin      string            `json:"stdin,omitempty"`
	InheritEnv bool              `json:"inherit_env,omitempty"`
	Stream     bool              `json:"stream,omitempty"`
}

type StreamFrame struct {
	Stdout []byte      `json:"stdout,omitempty"`
	Result *ExecResult `json:"result,omitempty"`
}

const streamContentType = "application/x-ndjson"

type ExecResult struct {
	Stdout   string `json:"stdout"`
	Stderr   string `json:"stderr"`
	ExitCode int    `json:"exit_code"`
	TimedOut bool   `json:"timed_out,omitempty"`
}

const defaultTimeout = 10 * time.Minute

type Server struct {
	token   string
	maxOut  int
	runFunc func(ctx context.Context, req ExecRequest, live io.Writer) ExecResult
	getenv  func(string) string
	livec   *http.Client
}

func NewServer(token string) *Server {
	s := &Server{token: token, maxOut: 10 << 20, getenv: os.Getenv, livec: &http.Client{}}
	s.runFunc = s.runCommand
	return s
}

const (
	BrowserLivePath   = "/browser/live"
	BrowserAnswerPath = BrowserLivePath + "/answer"
	BrowserPointPath  = BrowserLivePath + "/point"
)

var browserActs = map[string]string{BrowserAnswerPath: "/live/answer", BrowserPointPath: "/live/point"}

const browserActMax = 8 << 10

const browserURLEnv = "MCP_THULU_BROWSER_URL"

var uuidRE = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == BrowserLivePath && r.Method == http.MethodGet {
		s.serveBrowserLive(w, r)
		return
	}
	if path, ok := browserActs[r.URL.Path]; ok && r.Method == http.MethodPost {
		s.serveBrowserAct(w, r, path)
		return
	}
	if r.Method != http.MethodPost {
		apperr.WriteJSON(w, r, http.StatusMethodNotAllowed, apperr.New("execagent.errors.method_not_allowed"))
		return
	}
	if !s.authorized(r) {
		apperr.WriteJSON(w, r, 0, apperr.Unauthenticated("execagent.errors.unauthorized"))
		return
	}
	var req ExecRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
		apperr.WriteJSON(w, r, 0, apperr.WrapKind(apperr.KindInvalid, err, "execagent.errors.bad_request"))
		return
	}
	if len(req.Command) == 0 {
		apperr.WriteJSON(w, r, 0, apperr.Invalid("execagent.errors.command_required"))
		return
	}
	if req.Stream {
		s.serveStream(w, r, req)
		return
	}
	res := s.runFunc(r.Context(), req, nil)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(res)
}

func (s *Server) serveStream(w http.ResponseWriter, r *http.Request, req ExecRequest) {
	w.Header().Set("Content-Type", streamContentType)
	fw := &frameWriter{enc: json.NewEncoder(w)}
	if f, ok := w.(http.Flusher); ok {
		fw.flusher = f
	}
	res := s.runFunc(r.Context(), req, fw)
	fw.frame(StreamFrame{Result: &res})
}

type frameWriter struct {
	mu      sync.Mutex
	enc     *json.Encoder
	flusher http.Flusher
}

func (f *frameWriter) Write(p []byte) (int, error) {
	f.frame(StreamFrame{Stdout: p})
	return len(p), nil
}

func (f *frameWriter) frame(fr StreamFrame) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.enc.Encode(fr); err != nil {
		return
	}
	if f.flusher != nil {
		f.flusher.Flush()
	}
}

func (s *Server) serveBrowserLive(w http.ResponseWriter, r *http.Request) {
	if !s.authorized(r) {
		apperr.WriteJSON(w, r, 0, apperr.Unauthenticated("execagent.errors.unauthorized"))
		return
	}
	target, ok := s.browserURL("/live")
	if !ok {
		apperr.WriteJSON(w, r, 0, apperr.NotFound("execagent.errors.no_browser"))
		return
	}
	if sess := r.URL.Query().Get("session"); uuidRE.MatchString(sess) {
		target.RawQuery = url.Values{"session": {sess}}.Encode()
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, target.String(), http.NoBody)
	if err != nil {
		apperr.WriteJSON(w, r, 0, apperr.WrapKind(apperr.KindInternal, err, "execagent.errors.build_request"))
		return
	}
	if key := r.Header.Get("X-API-Key"); key != "" {
		req.Header.Set("X-API-Key", key)
	}
	resp, err := s.livec.Do(req)
	if err != nil {
		apperr.WriteJSON(w, r, 0, apperr.WrapKind(apperr.KindUnavailable, err, "execagent.errors.browser_unreachable"))
		return
	}
	defer resp.Body.Close()
	if ct := resp.Header.Get("Content-Type"); ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	w.Header().Set("Cache-Control", "no-cache, no-transform") //i18n:ignore HTTP header value
	w.WriteHeader(resp.StatusCode)
	flusher, canFlush := w.(http.Flusher)
	buf := make([]byte, 32<<10)
	for {
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			if _, werr := w.Write(buf[:n]); werr != nil {
				return
			}
			if canFlush {
				flusher.Flush()
			}
		}
		if rerr != nil {
			return
		}
	}
}

func (s *Server) browserURL(path string) (url.URL, bool) {
	u, err := url.Parse(s.getenv(browserURLEnv))
	if err != nil || u.Hostname() != "127.0.0.1" || u.Port() == "" {
		return url.URL{}, false
	}
	return url.URL{Scheme: "http", Host: net.JoinHostPort("127.0.0.1", u.Port()), Path: path}, true
}

func (s *Server) serveBrowserAct(w http.ResponseWriter, r *http.Request, path string) {
	if !s.authorized(r) {
		apperr.WriteJSON(w, r, 0, apperr.Unauthenticated("execagent.errors.unauthorized"))
		return
	}
	target, ok := s.browserURL(path)
	if !ok {
		apperr.WriteJSON(w, r, 0, apperr.NotFound("execagent.errors.no_browser"))
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, target.String(), io.LimitReader(r.Body, browserActMax))
	if err != nil {
		apperr.WriteJSON(w, r, 0, apperr.WrapKind(apperr.KindInternal, err, "execagent.errors.build_request"))
		return
	}
	req.Header.Set("Content-Type", "application/json")
	if key := r.Header.Get("X-API-Key"); key != "" {
		req.Header.Set("X-API-Key", key)
	}
	resp, err := s.livec.Do(req)
	if err != nil {
		apperr.WriteJSON(w, r, 0, apperr.WrapKind(apperr.KindUnavailable, err, "execagent.errors.browser_unreachable"))
		return
	}
	defer resp.Body.Close()
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(resp.StatusCode)
	if _, err := io.Copy(w, io.LimitReader(resp.Body, browserActMax)); err != nil {
		return
	}
}

func (s *Server) authorized(r *http.Request) bool {
	const prefix = "Bearer " //i18n:ignore HTTP auth scheme
	h := r.Header.Get("Authorization")
	if len(h) <= len(prefix) {
		return false
	}
	got := h[len(prefix):]
	return subtle.ConstantTimeCompare([]byte(got), []byte(s.token)) == 1
}

func (s *Server) runCommand(ctx context.Context, req ExecRequest, live io.Writer) ExecResult {
	timeout := defaultTimeout
	if req.TimeoutMs > 0 {
		timeout = time.Duration(req.TimeoutMs) * time.Millisecond
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	//nolint:gosec // G204: running arbitrary tenant commands is this server's entire purpose; isolation is the Kata microVM around the pod.
	cmd := exec.CommandContext(ctx, req.Command[0], req.Command[1:]...)
	ownProcessGroup(cmd)
	if req.Cwd != "" {
		cmd.Dir = req.Cwd
	}
	if req.InheritEnv || len(req.Env) > 0 {
		var env []string
		if req.InheritEnv {
			env = os.Environ()
		}
		for k, v := range req.Env {
			env = append(env, k+"="+v)
		}
		cmd.Env = env
	}
	if req.Stdin != "" {
		cmd.Stdin = strings.NewReader(req.Stdin)
	}
	var stdout, stderr bytes.Buffer
	var out io.Writer = &stdout
	if live != nil {
		out = io.MultiWriter(&stdout, live)
	}
	cmd.Stdout = &limitedWriter{w: out, n: s.maxOut}
	cmd.Stderr = &limitedWriter{w: &stderr, n: s.maxOut}

	err := cmd.Run()
	res := ExecResult{Stdout: stdout.String(), Stderr: stderr.String()}
	if ctx.Err() == context.DeadlineExceeded {
		res.TimedOut = true
		res.ExitCode = -1
		return res
	}
	if err != nil {
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			res.ExitCode = ee.ExitCode()
		} else {
			res.ExitCode = -1
			res.Stderr += "\n" + err.Error()
		}
	}
	return res
}

func Exec(ctx context.Context, httpc *http.Client, baseURL, token string, req ExecRequest) (*ExecResult, error) {
	req.Stream = false
	return do(ctx, httpc, baseURL, token, req, nil)
}

func ExecStream(ctx context.Context, httpc *http.Client, baseURL, token string, req ExecRequest, live io.Writer) (*ExecResult, error) {
	req.Stream = true
	return do(ctx, httpc, baseURL, token, req, live)
}

func do(ctx context.Context, httpc *http.Client, baseURL, token string, req ExecRequest, live io.Writer) (*ExecResult, error) {
	body, err := json.Marshal(req)
	if err != nil {
		return nil, apperr.Wrap(err, "execagent.errors.marshal_request")
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, baseURL+"/exec", bytes.NewReader(body))
	if err != nil {
		return nil, apperr.Wrap(err, "execagent.errors.build_request")
	}
	httpReq.Header.Set("Authorization", "Bearer "+token) //i18n:ignore HTTP auth scheme
	httpReq.Header.Set("Content-Type", "application/json")
	if httpc == nil {
		httpc = http.DefaultClient
	}
	resp, err := httpc.Do(httpReq)
	if err != nil {
		return nil, apperr.WrapKind(apperr.KindUnavailable, err, "execagent.errors.call_sandbox")
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		msg, rerr := io.ReadAll(io.LimitReader(resp.Body, 4096))
		if rerr != nil {
			msg = nil
		}
		return nil, apperr.New("execagent.errors.sandbox_status", "status", resp.StatusCode, "body", errorBody(msg))
	}
	if req.Stream && strings.HasPrefix(resp.Header.Get("Content-Type"), streamContentType) {
		return readStream(resp.Body, live)
	}
	var res ExecResult
	if err := json.NewDecoder(resp.Body).Decode(&res); err != nil {
		return nil, apperr.Wrap(err, "execagent.errors.decode_result")
	}
	return &res, nil
}

func readStream(body io.Reader, live io.Writer) (*ExecResult, error) {
	dec := json.NewDecoder(body)
	for {
		var fr StreamFrame
		if err := dec.Decode(&fr); err != nil {
			return nil, apperr.Wrap(err, "execagent.errors.decode_result")
		}
		if fr.Result != nil {
			return fr.Result, nil
		}
		if len(fr.Stdout) > 0 && live != nil {
			if _, err := live.Write(fr.Stdout); err != nil {
				return nil, apperr.Wrap(err, "execagent.errors.decode_result")
			}
		}
	}
}

func errorBody(msg []byte) string {
	var b apperr.Body
	if json.Unmarshal(msg, &b) == nil && b.Error != "" {
		return b.Error
	}
	return string(bytes.TrimSpace(msg))
}

type limitedWriter struct {
	w io.Writer
	n int
}

func (l *limitedWriter) Write(p []byte) (int, error) {
	if l.n <= 0 {
		return len(p), nil
	}
	if len(p) > l.n {
		p = p[:l.n]
	}
	written, err := l.w.Write(p)
	l.n -= written
	return len(p), err
}
