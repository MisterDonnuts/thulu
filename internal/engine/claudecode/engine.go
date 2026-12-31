package claudecode

import (
	"context"
	"encoding/base64"
	"io"
	"iter"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/engine"
	"github.com/MisterDonnuts/thulu/internal/i18n"
)

const Name = "claude-code"

const (
	Package = "@anthropic-ai/claude-code"
	Version = "2.1.355"
)

type Config struct {
	EnvFile string
}

func New(cfg Config) engine.Engine { return &claudeCode{cfg: cfg} }

type claudeCode struct {
	cfg Config
}

func (c *claudeCode) Name() string { return Name }

func (c *claudeCode) ParseStream(r io.Reader) iter.Seq[engine.Event] {
	return parseStream(r)
}

func (c *claudeCode) AuthEnv(_ context.Context) []string {
	if c.cfg.EnvFile == "" {
		return nil
	}
	return readAuthFromEnvFile(c.cfg.EnvFile)
}

func (c *claudeCode) Capabilities() engine.Capabilities {
	return c.CapabilitiesIn(context.Background())
}

func (c *claudeCode) CapabilitiesIn(ctx context.Context) engine.Capabilities {
	return engine.Capabilities{
		CLI: engine.CLI{Package: Package, Version: Version, Binary: "claude"},

		ResumableSessions: true,
		StreamJSON:        true,
		StreamingInput:    true,
		EffortFlag:        true,
		MCP:               true,

		Skills: true,

		Models:        []string{"sonnet", "opus", "haiku"},
		DefaultModel:  "sonnet",
		ExecutorModel: "sonnet",
		Answers:       true,
		TurnBudget:    true,
		Pricing:       pricing,

		Label:            i18n.TCtx(ctx, "engine.labels.claude_code"),
		Provider:         "anthropic",
		BaseURLEnv:       "ANTHROPIC_BASE_URL",
		AuthorizationEnv: "ANTHROPIC_AUTH_TOKEN",
		KeyKinds: []engine.KeyKind{
			{
				ID:      "api",
				Label:   i18n.TCtx(ctx, "engine.labels.anthropic_api_key"),
				Prefix:  "sk-ant-api",
				EnvVars: []string{"ANTHROPIC_API_KEY"},
				Clears:  []string{"CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN"},
			},
			{
				ID:        "oauth",
				Label:     i18n.TCtx(ctx, "engine.labels.claude_oauth_token"),
				Prefix:    "sk-ant-oat",
				EnvVars:   []string{"CLAUDE_CODE_OAUTH_TOKEN"},
				Clears:    []string{"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"},
				NoGateway: true,
				OwnerOnly: true,
				KubeOptIn: KubeOAuthOptInEnv,
			},
			{
				ID:        "federation",
				Label:     i18n.TCtx(ctx, "engine.labels.anthropic_federation"),
				Federated: true,
				EnvVars:   federationVars,
				Clears:    []string{"ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN"},
				NoGateway: true,
			},
		},
		FederationEnv:      federationEnv,
		FederationAudience: FederationAudience,
		CloudProviders:     []string{engine.ProviderBedrock, engine.ProviderVertex},
		CloudEnv:           cloudEnv,
		CloudGatewayEnv:    cloudGatewayEnv,
		NonessentialTrafficEnv: map[string]string{
			"DISABLE_AUTOUPDATER":                      "1",
			"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
			"DISABLE_TELEMETRY":                        "1",
			"DISABLE_ERROR_REPORTING":                  "1",
		},
		PersonalLogin: personalLogin,
		MachineLogin:  machineLogin,
	}
}

const KubeOAuthOptInEnv = "OCTOPUS_KUBE_ALLOW_CLAUDE_OAUTH_TOKEN"

var pricing = []engine.ModelPrice{
	{Model: "claude-opus-5-6", InPerMTok: 4.0, OutPerMTok: 20.0, CacheReadPerMTok: 0.20, CacheCreatePerMTok: 5.0},
	{Model: "claude-opus-5-5", InPerMTok: 4.0, OutPerMTok: 20.0, CacheReadPerMTok: 0.20, CacheCreatePerMTok: 5.0},
	{Model: "claude-opus-5", InPerMTok: 5.0, OutPerMTok: 25.0, CacheReadPerMTok: 0.50, CacheCreatePerMTok: 6.25},
	{Model: "claude-opus-4-8", InPerMTok: 5.0, OutPerMTok: 25.0, CacheReadPerMTok: 0.50, CacheCreatePerMTok: 6.25},
	{Model: "claude-opus-4-7", InPerMTok: 5.0, OutPerMTok: 25.0, CacheReadPerMTok: 0.50, CacheCreatePerMTok: 6.25},
	{Model: "claude-opus-4-6", InPerMTok: 5.0, OutPerMTok: 25.0, CacheReadPerMTok: 0.50, CacheCreatePerMTok: 6.25},
	{Model: "claude-sonnet-5-6", InPerMTok: 2.0, OutPerMTok: 10.0, CacheReadPerMTok: 0.10, CacheCreatePerMTok: 2.50},
	{Model: "claude-sonnet-5-5", InPerMTok: 2.0, OutPerMTok: 10.0, CacheReadPerMTok: 0.10, CacheCreatePerMTok: 2.50},
	{Model: "claude-sonnet-5", InPerMTok: 2.0, OutPerMTok: 10.0, CacheReadPerMTok: 0.20, CacheCreatePerMTok: 2.50},
	{Model: "claude-sonnet-4-6", InPerMTok: 3.0, OutPerMTok: 15.0, CacheReadPerMTok: 0.30, CacheCreatePerMTok: 3.75},
	{Model: "claude-haiku-4-5", InPerMTok: 1.0, OutPerMTok: 5.0, CacheReadPerMTok: 0.10, CacheCreatePerMTok: 1.25},
	{Model: "claude-haiku-4-5-20251001", InPerMTok: 1.0, OutPerMTok: 5.0, CacheReadPerMTok: 0.10, CacheCreatePerMTok: 1.25},
	{Model: "claude-haiku-5-5", InPerMTok: 0.10, OutPerMTok: 0.50, CacheReadPerMTok: 0.01, CacheCreatePerMTok: 0.125},
	{Model: "opus", InPerMTok: 4.0, OutPerMTok: 20.0, CacheReadPerMTok: 0.20, CacheCreatePerMTok: 5.0, Family: true},
	{Model: "sonnet", InPerMTok: 2.0, OutPerMTok: 10.0, CacheReadPerMTok: 0.10, CacheCreatePerMTok: 2.50, Family: true},
	{Model: "haiku", InPerMTok: 0.10, OutPerMTok: 0.50, CacheReadPerMTok: 0.01, CacheCreatePerMTok: 0.125, Family: true},
}

const FederationAudience = "https://api.anthropic.com"

const IdentityJWTEnv = "OCTOPUS_ANTHROPIC_IDENTITY_JWT"

var federationVars = []string{
	IdentityJWTEnv,
	"ANTHROPIC_FEDERATION_RULE_ID",
	"ANTHROPIC_ORGANIZATION_ID",
	"ANTHROPIC_SERVICE_ACCOUNT_ID",
	"ANTHROPIC_WORKSPACE_ID",
}

func federationEnv(c engine.FederationConfig, identityToken string) map[string]string {
	env := map[string]string{}
	set := func(k, v string) {
		if v = strings.TrimSpace(v); v != "" {
			env[k] = v
		}
	}
	set(IdentityJWTEnv, identityToken)
	set("ANTHROPIC_FEDERATION_RULE_ID", c.RuleID)
	set("ANTHROPIC_ORGANIZATION_ID", c.OrganizationID)
	set("ANTHROPIC_SERVICE_ACCOUNT_ID", c.ServiceAccountID)
	set("ANTHROPIC_WORKSPACE_ID", c.WorkspaceID)
	return env
}

const VertexKeyFileEnv = "OCTOPUS_VERTEX_CREDENTIALS_B64"

func cloudEnv(c engine.CloudConfig) map[string]string {
	env := map[string]string{}
	set := func(k, v string) {
		if v = strings.TrimSpace(v); v != "" {
			env[k] = v
		}
	}
	switch c.Provider {
	case engine.ProviderBedrock:
		env["CLAUDE_CODE_USE_BEDROCK"] = "1"
		set("AWS_REGION", c.Region)
		set("ANTHROPIC_BEDROCK_BASE_URL", c.BaseURL)
		set("AWS_ACCESS_KEY_ID", c.Secret.AWSAccessKeyID)
		set("AWS_SECRET_ACCESS_KEY", c.Secret.AWSSecretAccessKey)
		set("AWS_SESSION_TOKEN", c.Secret.AWSSessionToken)
		set("AWS_BEARER_TOKEN_BEDROCK", c.Secret.BedrockAPIKey)
	case engine.ProviderVertex:
		env["CLAUDE_CODE_USE_VERTEX"] = "1"
		set("CLOUD_ML_REGION", c.Region)
		set("ANTHROPIC_VERTEX_PROJECT_ID", c.ProjectID)
		set("ANTHROPIC_VERTEX_BASE_URL", c.BaseURL)
		if sa := strings.TrimSpace(c.Secret.GCPServiceAccountJSON); sa != "" {
			env[VertexKeyFileEnv] = base64.StdEncoding.EncodeToString([]byte(sa))
		}
	default:
		return env
	}
	set("ANTHROPIC_DEFAULT_HAIKU_MODEL", c.SmallFastModel)
	set("ANTHROPIC_SMALL_FAST_MODEL", c.SmallFastModel)
	return env
}

func cloudGatewayEnv(c engine.CloudConfig, runToken string) map[string]string {
	c.Secret = engine.CloudSecret{}
	env := cloudEnv(c)
	switch c.Provider {
	case engine.ProviderBedrock:
		env["CLAUDE_CODE_SKIP_BEDROCK_AUTH"] = "1"
	case engine.ProviderVertex:
		env["CLAUDE_CODE_SKIP_VERTEX_AUTH"] = "1"
	default:
		return env
	}
	if runToken != "" {
		env["ANTHROPIC_AUTH_TOKEN"] = runToken
	}
	return env
}

func init() { engine.Register(New(Config{})) }
