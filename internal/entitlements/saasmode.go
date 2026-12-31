package entitlements

import (
	"os"
	"strings"
)

const SaaSModeEnv = "OCTOPUS_SAAS_MODE"

func SaaSMode() bool {
	v := strings.TrimSpace(os.Getenv(SaaSModeEnv))
	return v == "1" || strings.EqualFold(v, "true")
}
