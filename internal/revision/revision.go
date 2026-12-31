package revision

import (
	"crypto/sha256"
	"encoding/hex"
)

func Of(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:16])
}

func Stale(base, current, next string) bool {
	return base != "" && base != Of(current) && next != current
}
