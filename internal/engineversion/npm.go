package engineversion

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/release"
)

const (
	EnvRegistry     = "NPM_CONFIG_REGISTRY"
	defaultRegistry = "https://registry.npmjs.org"
	maxAnswer       = 1 << 20
)

type npm struct {
	base   string
	client *http.Client
}

func LookupFromEnv(getenv func(string) string) Lookup {
	base := strings.TrimRight(strings.TrimSpace(getenv(EnvRegistry)), "/")
	if base == "" {
		if strings.TrimSpace(getenv(release.EnvSource)) == release.SourceOff {
			return nil
		}
		base = defaultRegistry
	}
	return &npm{base: base, client: &http.Client{Timeout: 15 * time.Second}}
}

func (n *npm) Latest(ctx context.Context, pkg string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, n.base+"/"+pkg+"/latest", http.NoBody)
	if err != nil {
		return "", registryErr(err, pkg)
	}
	req.Header.Set("Accept", "application/json")
	resp, err := n.client.Do(req)
	if err != nil {
		return "", registryErr(err, pkg)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", apperr.Unavailable("engineversion.errors.registry_status", "package", pkg, "status", resp.StatusCode)
	}
	var out struct {
		Version string `json:"version"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxAnswer)).Decode(&out); err != nil {
		return "", registryErr(err, pkg)
	}
	return out.Version, nil
}

func registryErr(err error, pkg string) error {
	var ue *url.Error
	if errors.As(err, &ue) {
		err = ue.Err
	}
	return apperr.WrapKind(apperr.KindUnavailable, err, "engineversion.errors.registry", "package", pkg)
}
