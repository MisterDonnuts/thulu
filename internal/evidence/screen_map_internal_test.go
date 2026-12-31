package evidence

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestTakeSecretsFollowTheFlowsItCalls(t *testing.T) {
	take := json.RawMessage(`{"steps":[{"kind":"use","flow":"login"},{"kind":"fill","target":"#c","secret":"COUPON"}]}`)
	flows := []Flow{
		{Name: "login", Steps: json.RawMessage(`[{"kind":"fill","target":"#pw","secret":"QA_PASSWORD"},{"kind":"use","flow":"mfa"}]`)},
		{Name: "mfa", Steps: json.RawMessage(`[{"kind":"fill","target":"#otp","secret":"QA_OTP"},{"kind":"use","flow":"login"}]`)},
	}
	if got := strings.Join(takeSecrets(take, flows), ","); got != "COUPON,QA_OTP,QA_PASSWORD" {
		t.Fatalf("secrets = %s", got)
	}
}

func TestVersionOf(t *testing.T) {
	for _, c := range [][3]string{{"0123456789abcdef", "main", "main@0123456789ab"}, {"", "feat/x", "feat/x"}, {"abc", "", "abc"}} {
		if got := versionOf(c[0], c[1]); got != c[2] {
			t.Errorf("%v = %s", c, got)
		}
	}
}
