package daemon

import (
	"context"
	"log"
	"os"

	"github.com/docker/docker/client"

	"github.com/MisterDonnuts/thulu/internal/agentimage"
	"github.com/MisterDonnuts/thulu/internal/api"
	"github.com/MisterDonnuts/thulu/internal/engineversion"
	"github.com/MisterDonnuts/thulu/internal/i18n"
	"github.com/MisterDonnuts/thulu/internal/kubert"
	"github.com/MisterDonnuts/thulu/internal/settings"
)

func startEngineVersions(ctx context.Context, srv *api.Server, store *settings.Store, docker *client.Client, kubeRT *kubert.Runtime) {
	cfg := engineversion.Config{Store: store, Lookup: engineversion.LookupFromEnv(os.Getenv)}
	switch {
	case kubeRT != nil:
		cfg.Installer, cfg.OnChange = kubeEngineInstaller(kubeRT)
	case docker != nil:
		cfg.Installer = &engineversion.DockerInstaller{
			Docker: docker,
			Image:  func(name string) (string, string) { return agentimage.FromEnv(os.Getenv).For(name) },
			Env:    srv.Dispatcher().LoginEgressEnv,
		}
	}
	m := engineversion.New(ctx, cfg)
	srv.SetEngineVersions(m)
	if cfg.Lookup == nil {
		log.Printf("[engines] %s", i18n.Log("daemon.log.engine_lookups_off"))
	}
	go m.Run(ctx)
}
