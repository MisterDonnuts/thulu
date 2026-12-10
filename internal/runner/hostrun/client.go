package hostrun

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/logx"
	"github.com/MisterDonnuts/thulu/internal/runner"
)

type Client struct {
	base       string
	credential string
	version    string
	http       *http.Client
}

func NewClient(base, credential, version string) *Client {
	return &Client{
		base: strings.TrimRight(base, "/"), credential: credential, version: version,
		// No overall timeout: the claim long-polls up to runner.ClaimWait and an upload goes at the
		// link's speed. Each call carries its own context.
		http: &http.Client{},
	}
}

type callError struct {
	Status int
	Body   string
}

func (e *callError) Error() string { return http.StatusText(e.Status) + ": " + e.Body }

func isNotHeld(err error) bool {
	var ce *callError
	return asCallError(err, &ce) && (ce.Status == http.StatusConflict || ce.Status == http.StatusUnauthorized)
}

func asCallError(err error, target **callError) bool {
	ce, ok := err.(*callError) //nolint:errorlint // do returns it unwrapped
	if ok {
		*target = ce
	}
	return ok
}

func (c *Client) do(ctx context.Context, method, path, contentType string, body io.Reader, out any) error {
	req, err := http.NewRequestWithContext(ctx, method, c.base+"/runner/v1/"+path, body)
	if err != nil {
		return apperr.Wrap(err, "hostrun.errors.call", "path", path)
	}
	req.Header.Set(runner.ProtocolHeader, strconv.Itoa(runner.ProtocolVersion))
	req.Header.Set("User-Agent", "octopus-runner/"+c.version) //i18n:ignore HTTP user agent
	// The daemon's refusals reach the person at this terminal (`thulu add`), in their language.
	req.Header.Set("Accept-Language", i18n.DaemonLocale())
	if c.credential != "" {
		req.Header.Set("Authorization", "Bearer "+c.credential) //i18n:ignore HTTP auth scheme
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return apperr.Wrap(err, "hostrun.errors.call", "path", path)
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		b, rerr := io.ReadAll(io.LimitReader(resp.Body, 4096))
		logx.Warn(rerr, "hostrun.log.read_answer_failed", "path", path)
		return &callError{Status: resp.StatusCode, Body: strings.TrimSpace(string(b))}
	}
	if out == nil || resp.StatusCode == http.StatusNoContent {
		return nil
	}
	if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
		return apperr.Wrap(err, "hostrun.errors.call", "path", path)
	}
	return nil
}

func (c *Client) postJSON(ctx context.Context, path string, in, out any) error {
	b, err := json.Marshal(in)
	if err != nil {
		return apperr.Wrap(err, "hostrun.errors.call", "path", path)
	}
	return c.do(ctx, http.MethodPost, path, "application/json", bytes.NewReader(b), out)
}

func (c *Client) Register(ctx context.Context, req runner.RegisterRequest) (*runner.RegisterResponse, error) {
	var out runner.RegisterResponse
	if err := c.postJSON(ctx, "register", req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) Claim(ctx context.Context, projects []string, kinds ...string) (*runner.ClaimResponse, error) {
	ctx, cancel := context.WithTimeout(ctx, runner.ClaimWait+30*time.Second)
	defer cancel()
	var out runner.ClaimResponse
	err := c.postJSON(ctx, "claim", runner.ClaimRequest{Projects: projects, Version: c.version, Kinds: kinds}, &out)
	return &out, err
}

func (c *Client) Heartbeat(ctx context.Context, jobID string) (*runner.HeartbeatResponse, error) {
	var out runner.HeartbeatResponse
	err := c.postJSON(ctx, "jobs/"+jobID+"/heartbeat", struct{}{}, &out)
	return &out, err
}

// Steer reports what became of the messages taken last time and long-polls for the next ones.
func (c *Client) Steer(ctx context.Context, jobID string, acks []runner.SteerAck) (*runner.SteerResponse, error) {
	ctx, cancel := context.WithTimeout(ctx, runner.ClaimWait+30*time.Second)
	defer cancel()
	var out runner.SteerResponse
	err := c.postJSON(ctx, "jobs/"+jobID+"/steer", runner.SteerRequest{Acks: acks}, &out)
	return &out, err
}

func (c *Client) Log(ctx context.Context, jobID string, chunk []byte) error {
	return c.do(ctx, http.MethodPost, "jobs/"+jobID+"/log", "text/plain", bytes.NewReader(chunk), nil)
}

// Stdout sends a chat turn's engine output as it prints; offset is what was sent before chunk.
func (c *Client) Stdout(ctx context.Context, jobID string, offset int64, chunk []byte) error {
	path := "jobs/" + jobID + "/stdout?" + runner.StdoutOffsetParam + "=" + strconv.FormatInt(offset, 10)
	return c.do(ctx, http.MethodPost, path, "text/plain", bytes.NewReader(chunk), nil)
}

// Outputs uploads dir and returns the files left out: the ones over the runner's budget, then any
// the daemon refused to keep.
func (c *Client) Outputs(ctx context.Context, jobID, dir string) ([]runner.SkippedOutput, error) {
	pr, pw := io.Pipe()
	packed := make(chan []runner.SkippedOutput, 1)
	go func() {
		skipped, err := runner.PackOutputs(dir, pw)
		packed <- skipped
		pw.CloseWithError(err)
	}()
	var answer runner.OutputsResponse
	err := c.do(ctx, http.MethodPut, "jobs/"+jobID+"/outputs", "application/gzip", pr, &answer)
	logx.Close(pr, "outputs upload") //i18n:ignore resource name in a log line
	skipped := <-packed
	return append(skipped, answer.Skipped...), err
}

// DiffSnapshot sends one project's diff (project.DiffSnapshot as gzip JSON) while the job is held.
func (c *Client) DiffSnapshot(ctx context.Context, jobID string, gz []byte) error {
	return c.do(ctx, http.MethodPost, "jobs/"+jobID+"/"+runner.DiffSnapshotPath, "application/gzip", bytes.NewReader(gz), nil)
}

func (c *Client) Finish(ctx context.Context, jobID string, res runner.FinishRequest) error {
	return c.postJSON(ctx, "jobs/"+jobID+"/finish", res, nil)
}

func (c *Client) AddProject(ctx context.Context, req runner.AddProjectRequest) (*runner.AddProjectResponse, error) {
	var out runner.AddProjectResponse
	if err := c.postJSON(ctx, "projects", req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) Inventory(ctx context.Context, inv runner.Inventory) error {
	b, err := json.Marshal(inv)
	if err != nil {
		return apperr.Wrap(err, "hostrun.errors.call", "path", "inventory")
	}
	return c.do(ctx, http.MethodPut, "inventory", "application/json", bytes.NewReader(b), nil)
}
