package entitlements

import "time"

type PlanChange struct {
	WorkspaceID string
	Plan        Plan
	Agents      int
	Nodes       int
	Customer    string
}

type Billing interface {
	VerifySignature(payload []byte, sigHeader, secret string, now time.Time) error
	ResolvePlanChange(payload []byte) (PlanChange, bool, error)
}

var BillingProvider Billing
