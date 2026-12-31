package engine

const LLMSourceEnv = "OCTOPUS_LLM_SOURCE"

const LLMProfileEnv = "OCTOPUS_LLM_PROFILE"

func HostAuthApplies(env map[string]string) bool {
	src := env[LLMSourceEnv]
	return src == "" || src == "host"
}

const LLMGatewayEnv = "OCTOPUS_LLM_GATEWAY"

func ViaGateway(env map[string]string) bool {
	return env[LLMGatewayEnv] == "1"
}
