package jev

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

const (
	MaxRequest  = 1 << 20
	maxResponse = 4 << 20
	timeout     = 60 * time.Second
	retries     = 2
)

type Request struct {
	Model     string           `json:"model,omitempty"`
	State     json.RawMessage  `json:"state"`
	Questions json.RawMessage  `json:"questions"`
	Assets    map[string]Asset `json:"assets,omitempty"`
}

type Asset struct {
	Type   string `json:"type"`
	Format string `json:"format"`
	Data   string `json:"data_base64,omitempty"`
	Bytes  int    `json:"bytes,omitempty"`
}

func (r *Request) ForLog() *Request {
	if len(r.Assets) == 0 {
		return r
	}
	out := *r
	out.Assets = make(map[string]Asset, len(r.Assets))
	for ref, a := range r.Assets {
		out.Assets[ref] = Asset{Type: a.Type, Format: a.Format, Bytes: base64.StdEncoding.DecodedLen(len(a.Data))}
	}
	return &out
}

type Client struct {
	HTTP *http.Client
}

func New() *Client { return &Client{HTTP: &http.Client{Timeout: timeout}} }

func Decode(body []byte, images bool) (*Request, error) {
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, apperr.Invalid("jev.errors.bad_request")
	}
	if _, ok := raw["assets"]; ok && !images {
		return nil, apperr.Invalid("jev.errors.no_assets")
	}
	var req Request
	if err := json.Unmarshal(body, &req); err != nil {
		return nil, apperr.Invalid("jev.errors.bad_request")
	}
	if !validAssets(req.Assets) {
		return nil, apperr.Invalid("jev.errors.bad_asset")
	}
	q := bytes.TrimSpace(req.Questions)
	if len(q) < 2 || q[0] != '{' || string(q) == "{}" {
		return nil, apperr.Invalid("jev.errors.no_questions")
	}
	if len(bytes.TrimSpace(req.State)) == 0 {
		req.State = json.RawMessage(`{}`)
	}
	if req.Model == "" {
		req.Model = "jev-latest"
	}
	return &req, nil
}

func validAssets(assets map[string]Asset) bool {
	if len(assets) > 1 {
		return false
	}
	for ref, a := range assets {
		if len(ref) < 16 || a.Type != "image" || a.Bytes != 0 {
			return false
		}
		data, err := base64.StdEncoding.DecodeString(a.Data)
		if err != nil {
			return false
		}
		want := map[string]string{"jpg": "image/jpeg", "png": "image/png"}[a.Format]
		if want == "" || http.DetectContentType(data) != want {
			return false
		}
	}
	return true
}

type Answer struct {
	Status   int
	Body     []byte
	Attempts int
	Took     time.Duration
}

func (c *Client) Ask(ctx context.Context, baseURL, key string, req *Request) (*Answer, error) {
	body, err := json.Marshal(req)
	if err != nil {
		return nil, apperr.Wrap(err, "jev.errors.bad_request")
	}
	url := strings.TrimRight(baseURL, "/") + "/v1/systemone"
	start := time.Now()
	var ans *Answer
	for attempt := 1; ; attempt++ {
		ans, err = c.once(ctx, url, key, body, len(req.Assets) > 0)
		if err != nil {
			return nil, err
		}
		ans.Attempts = attempt
		if !retryable(ans.Status) || attempt > retries {
			break
		}
		select {
		case <-ctx.Done():
			return nil, apperr.WrapKind(apperr.KindTimeout, ctx.Err(), "jev.errors.unreachable")
		case <-time.After(time.Duration(400<<(attempt-1)) * time.Millisecond):
		}
	}
	ans.Took = time.Since(start)
	return ans, nil
}

func (c *Client) once(ctx context.Context, url, key string, body []byte, images bool) (*Answer, error) {
	hreq, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return nil, apperr.Wrap(err, "jev.errors.unreachable")
	}
	hreq.Header.Set("Content-Type", "application/json")
	hreq.Header.Set("Authorization", "Bearer "+key) //i18n:ignore HTTP auth scheme
	if images {
		hreq.Header.Set("TypeSafe-Danger-Zone-Images", "true") //i18n:ignore HTTP header
	}
	res, err := c.HTTP.Do(hreq)
	if err != nil {
		return nil, apperr.WrapKind(apperr.KindUnavailable, err, "jev.errors.unreachable")
	}
	defer func() { _ = res.Body.Close() }()
	out, err := io.ReadAll(io.LimitReader(res.Body, maxResponse))
	if err != nil {
		return nil, apperr.WrapKind(apperr.KindUnavailable, err, "jev.errors.unreachable")
	}
	return &Answer{Status: res.StatusCode, Body: out}, nil
}

func retryable(status int) bool {
	return status == http.StatusTooManyRequests || status == 529 || status == http.StatusBadGateway ||
		status == http.StatusServiceUnavailable || status == http.StatusGatewayTimeout
}

//i18n:ignore a fixed request to TypeSafe, never shown
func Probe() *Request {
	return &Request{
		Model: "jev-latest",
		State: json.RawMessage(`{"text":"ping"}`), //i18n:ignore request body
		//i18n:ignore request body
		Questions: json.RawMessage(`{"ok":{"type":"noul","instructions":"Is the text a greeting or a ping?"}}`),
	}
}
