// Copyright (c) 2026 Mister.D LLC. Licensed under the Thulu Enterprise License, see ee/LICENSE.
// SPDX-License-Identifier: LicenseRef-Thulu-Enterprise

package kuberuntime

import (
	"context"
	"log"
	"maps"
	"path"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/MisterDonnuts/thulu/internal/agentimage"
	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/buildinfo"
	"github.com/MisterDonnuts/thulu/internal/engine"
	"github.com/MisterDonnuts/thulu/internal/engine/claudecode"
	"github.com/MisterDonnuts/thulu/internal/i18n"
)

// Env vars of the agent image builder.
const (
	EnvImageBuild             = "OCTOPUS_AGENT_IMAGE_BUILD"
	EnvImageBuildNamespace    = "OCTOPUS_AGENT_IMAGE_BUILD_NAMESPACE"
	EnvImageBuildPushRegistry = "OCTOPUS_AGENT_IMAGE_BUILD_PUSH_REGISTRY"
	EnvImageBuildPullRegistry = "OCTOPUS_AGENT_IMAGE_BUILD_PULL_REGISTRY"
	EnvImageBuildInsecure     = "OCTOPUS_AGENT_IMAGE_BUILD_INSECURE"
	EnvImageBuildAuthSecret   = "OCTOPUS_AGENT_IMAGE_BUILD_AUTH_SECRET"
	EnvImageBuildBuilderImage = "OCTOPUS_AGENT_IMAGE_BUILD_BUILDER_IMAGE"
)

// Labels images/kube-agent/Dockerfile writes; an image without them is left alone.
const (
	LabelClaudeCodeInstall = "io.thulu.claude-code.install"
	LabelClaudeCodeVersion = "io.thulu.claude-code.version"
	claudeInstallFirstRun  = "first-run"
)

const (
	ImageBuildPending  = "pending"
	ImageBuildBuilding = "building"
	ImageBuildReady    = "ready"
	ImageBuildFailed   = "failed"
	ImageBuildSkipped  = "skipped"
)

const (
	imageBuildRetry   = 30 * time.Minute
	imageBuildTimeout = 30 * time.Minute
)

type ImageBuildConfig struct {
	Namespace    string
	PushRegistry string
	PullRegistry string
	Insecure     bool
	AuthSecret   string
	BuilderImage string
}

func (c ImageBuildConfig) enabled() bool {
	return c.Namespace != "" && c.PushRegistry != "" && c.BuilderImage != ""
}

func imageBuildFromEnv(env func(string) string) ImageBuildConfig {
	if !truthy(env(EnvImageBuild)) {
		return ImageBuildConfig{}
	}
	c := ImageBuildConfig{
		Namespace:    env(EnvImageBuildNamespace),
		PushRegistry: strings.TrimSuffix(env(EnvImageBuildPushRegistry), "/"),
		PullRegistry: strings.TrimSuffix(env(EnvImageBuildPullRegistry), "/"),
		Insecure:     truthy(env(EnvImageBuildInsecure)),
		AuthSecret:   env(EnvImageBuildAuthSecret),
		BuilderImage: env(EnvImageBuildBuilderImage),
	}
	if c.PullRegistry == "" {
		c.PullRegistry = c.PushRegistry
	}
	return c
}

// ImageBuildStatus is one base image and what became of it.
type ImageBuildStatus struct {
	Base     string
	Image    string
	State    string
	Job      string
	Err      error
	Since    time.Time
	Target   string
	Versions map[string]string
	from     string
	bake     []bakedEngine
}

type bakedEngine struct {
	name, binary string
	version      string
}

type imageBuilder struct {
	rt   *Runtime
	cfg  ImageBuildConfig
	reg  imageRegistry
	poll time.Duration
	now  func() time.Time

	turn chan struct{}
	kick chan struct{}

	mu       sync.RWMutex
	versions map[string]string
	built    map[string]string
	status   map[string]ImageBuildStatus
	order    []string
}

func newImageBuilder(rt *Runtime, cfg ImageBuildConfig) *imageBuilder {
	return &imageBuilder{
		rt: rt, cfg: cfg, reg: ggcrRegistry{insecureHost: insecureHost(cfg)},
		poll: 5 * time.Second, now: time.Now,
		turn: make(chan struct{}, 1), kick: make(chan struct{}, 1),
		versions: map[string]string{}, built: map[string]string{}, status: map[string]ImageBuildStatus{},
	}
}

func insecureHost(cfg ImageBuildConfig) string {
	if !cfg.Insecure {
		return ""
	}
	host, _, _ := strings.Cut(cfg.PushRegistry, "/")
	return host
}

type baseBuild struct {
	image    string
	versions map[string]string
}

func (b *imageBuilder) bases(versions map[string]string) []baseBuild {
	imgs := agentimage.Images{Override: b.rt.cfg.Image, ByEngine: b.rt.cfg.EngineImages}
	out := []baseBuild{}
	for _, name := range agentimage.Engines {
		img, _ := imgs.For(name)
		version := versions[name]
		if img == "" || (version == "" && name != claudecode.Name) {
			continue
		}
		i := slices.IndexFunc(out, func(x baseBuild) bool { return x.image == img })
		if i < 0 {
			i = len(out)
			out = append(out, baseBuild{image: img, versions: map[string]string{}})
		}
		if version != "" {
			out[i].versions[name] = version
		}
	}
	return out
}

func (b *imageBuilder) current(base baseBuild) bool {
	b.mu.RLock()
	defer b.mu.RUnlock()
	s, ok := b.status[base.image]
	return ok && s.State == ImageBuildReady && maps.Equal(s.Versions, base.versions)
}

func (b *imageBuilder) chosen() map[string]string {
	b.mu.RLock()
	defer b.mu.RUnlock()
	return b.versions
}

func (b *imageBuilder) choose(versions map[string]string) {
	b.mu.Lock()
	b.versions = maps.Clone(versions)
	b.mu.Unlock()
	b.wake()
}

func (b *imageBuilder) wake() {
	select {
	case b.kick <- struct{}{}:
	default:
	}
}

func (b *imageBuilder) lookup(image string) (string, bool) {
	b.mu.RLock()
	defer b.mu.RUnlock()
	ref, ok := b.built[image]
	return ref, ok
}

func (b *imageBuilder) set(s ImageBuildStatus) {
	s.Since = b.now().UTC()
	b.mu.Lock()
	defer b.mu.Unlock()
	if _, ok := b.status[s.Base]; !ok {
		b.order = append(b.order, s.Base)
	}
	b.status[s.Base] = s
	if s.State == ImageBuildReady {
		b.built[s.Base] = s.Image
	}
}

func (b *imageBuilder) snapshot() []ImageBuildStatus {
	b.mu.RLock()
	defer b.mu.RUnlock()
	out := make([]ImageBuildStatus, 0, len(b.order))
	for _, base := range b.order {
		out = append(out, b.status[base])
	}
	return out
}

func (b *imageBuilder) run(ctx context.Context) {
	for {
		failed := false
		for _, base := range b.bases(b.chosen()) {
			if b.current(base) {
				continue
			}
			if s := b.ensure(ctx, base); s.State == ImageBuildFailed {
				failed = true
			}
		}
		if !failed {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-b.kick:
		case <-time.After(imageBuildRetry):
		}
	}
}

func (b *imageBuilder) loop(ctx context.Context) {
	for {
		b.run(ctx)
		select {
		case <-ctx.Done():
			return
		case <-b.kick:
		}
	}
}

func (b *imageBuilder) ensure(ctx context.Context, base baseBuild) ImageBuildStatus {
	select {
	case b.turn <- struct{}{}:
		defer func() { <-b.turn }()
	case <-ctx.Done():
		return ImageBuildStatus{Base: base.image, State: ImageBuildFailed, Err: ctx.Err()}
	}
	s := b.plan(ctx, base)
	if s.State != ImageBuildBuilding {
		b.finish(s)
		return s
	}
	b.set(s)
	log.Printf("[kuberuntime] %s", i18n.Log("kuberuntime.log.image_build_started", "base", s.Base, "image", s.Target, "job", s.Job))
	start := b.now()
	if err := b.build(ctx, s); err != nil {
		s.State, s.Err = ImageBuildFailed, err
		b.finish(s)
		return s
	}
	s.State = ImageBuildReady
	b.finish(s)
	log.Printf("[kuberuntime] %s", i18n.Log("kuberuntime.log.image_build_done", "image", s.Image,
		"seconds", int(b.now().Sub(start).Seconds())))
	return s
}

func (b *imageBuilder) finish(s ImageBuildStatus) {
	b.set(s)
	switch s.State {
	case ImageBuildReady:
		log.Printf("[kuberuntime] %s", i18n.Log("kuberuntime.log.image_build_ready", "base", s.Base, "image", s.Image))
	case ImageBuildSkipped:
		log.Printf("[kuberuntime] %s", i18n.Log("kuberuntime.log.image_build_skipped", "base", s.Base,
			"reason", s.Err))
	case ImageBuildFailed:
		log.Printf("[kuberuntime] %s", i18n.Log("kuberuntime.log.image_build_failed", "base", s.Base,
			"reason", s.Err))
	}
}

func (b *imageBuilder) plan(ctx context.Context, bb baseBuild) ImageBuildStatus {
	base := bb.image
	s := ImageBuildStatus{Base: base, Versions: bb.versions}
	if len(b.rt.cfg.ForwardEnv) > 0 || len(b.rt.cfg.CABundle) > 0 {
		s.State, s.Err = ImageBuildSkipped, apperr.Precondition("kuberuntime.image_build.proxy_or_ca")
		return s
	}
	auth, err := b.credentials(ctx)
	if err != nil {
		s.State, s.Err = ImageBuildFailed, err
		return s
	}
	info, err := b.reg.base(ctx, b.readRef(base), auth)
	if err != nil {
		s.State, s.Err = ImageBuildSkipped, apperr.Wrap(err, "kuberuntime.image_build.base_unreadable", "image", base)
		return s
	}
	install := info.labels[LabelClaudeCodeInstall]
	if install == "" {
		s.State, s.Err = ImageBuildSkipped, apperr.Precondition("kuberuntime.image_build.no_label", "image", base)
		return s
	}
	s.bake = b.toBake(bb, install == claudeInstallFirstRun)
	if len(s.bake) == 0 {
		s.State, s.Err = ImageBuildSkipped, apperr.Precondition("kuberuntime.image_build.bundled", "image", base)
		return s
	}
	target := targetName(base, info, bb.versions)
	s.Target = b.cfg.PushRegistry + "/" + target
	s.Image = b.cfg.PullRegistry + "/" + target
	ok, err := b.reg.exists(ctx, s.Target, auth)
	if err != nil {
		s.State, s.Err = ImageBuildFailed, apperr.Wrap(err, "kuberuntime.image_build.registry_unreachable",
			"registry", b.cfg.PushRegistry)
		return s
	}
	if ok {
		s.State = ImageBuildReady
		return s
	}
	s.State, s.Job, s.from = ImageBuildBuilding, imageBuildJobName(s.Target), info.pinned
	return s
}

func (b *imageBuilder) toBake(bb baseBuild, claudeFirstRun bool) []bakedEngine {
	imgs := agentimage.Images{Override: b.rt.cfg.Image, ByEngine: b.rt.cfg.EngineImages}
	var out []bakedEngine
	for _, name := range agentimage.Engines {
		version := bb.versions[name]
		if version == "" {
			if img, _ := imgs.For(name); name != claudecode.Name || !claudeFirstRun || img != bb.image {
				continue
			}
		}
		if eng, err := engine.Get(name); err == nil {
			out = append(out, bakedEngine{name: name, binary: eng.Capabilities().CLI.Binary, version: version})
		}
	}
	return out
}

func (b *imageBuilder) readRef(base string) string {
	pull, push := b.cfg.PullRegistry, b.cfg.PushRegistry
	if pull == "" || pull == push || !strings.HasPrefix(base, pull+"/") {
		return base
	}
	return push + strings.TrimPrefix(base, pull)
}

var tagUnsafe = regexp.MustCompile(`[^A-Za-z0-9_.-]+`)

func targetName(base string, info baseImage, versions map[string]string) string {
	repo := base
	if at := strings.Index(repo, "@"); at >= 0 {
		repo = repo[:at]
	}
	if c := strings.LastIndex(repo, ":"); c > strings.LastIndex(repo, "/") {
		repo = repo[:c]
	}
	digest := strings.TrimPrefix(info.digest, "sha256:")
	if len(digest) > 12 {
		digest = digest[:12]
	}
	claude := versions[claudecode.Name]
	if claude == "" {
		claude = info.labels[LabelClaudeCodeVersion]
	}
	tag := tagUnsafe.ReplaceAllString(buildinfo.Version, "_") + "-cc" + tagUnsafe.ReplaceAllString(claude, "_")
	for _, name := range agentimage.Engines {
		if v := versions[name]; v != "" && name != claudecode.Name {
			tag += "-" + name + v
		}
	}
	tag += "-" + digest
	tag = strings.TrimLeft(tag, ".-")
	if len(tag) > 128 {
		tag = tag[:128]
	}
	return path.Base(repo) + ":" + tag
}

// StartImageBuild must run once, from the daemon that holds the singleton lease.
func (r *Runtime) StartImageBuild(ctx context.Context, versions map[string]string) {
	if r.images != nil {
		r.images.choose(versions)
		go r.images.loop(ctx)
	}
}

// InstallEngine builds the image that carries the engine's new version.
func (r *Runtime) InstallEngine(ctx context.Context, name string, versions map[string]string) error {
	if r.images == nil {
		return nil
	}
	imgs := agentimage.Images{Override: r.cfg.Image, ByEngine: r.cfg.EngineImages}
	img, env := imgs.For(name)
	if img == "" {
		return apperr.Precondition("engineversion.errors.no_agent_image", "env", env)
	}
	for _, base := range r.images.bases(versions) {
		if base.image != img {
			continue
		}
		s := r.images.ensure(ctx, base)
		if s.State == ImageBuildFailed || apperr.Code(s.Err) == "kuberuntime.image_build.no_label" {
			r.images.wake()
			return s.Err
		}
	}
	return nil
}

func (r *Runtime) UseEngineVersions(versions map[string]string) {
	if r.images != nil {
		r.images.choose(versions)
	}
}

// ImageBuilds returns the status of each base image, nil when the build is off.
func (r *Runtime) ImageBuilds() []ImageBuildStatus {
	if r.images == nil {
		return nil
	}
	return r.images.snapshot()
}
