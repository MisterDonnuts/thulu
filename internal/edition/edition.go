package edition

import (
	"sync"
	"time"
)

type Feature string

const (
	AuditExport Feature = "audit_export"
	Kubernetes  Feature = "kubernetes"
	SaaS        Feature = "saas"
)

const (
	Community  = "ce"
	Enterprise = "ee"
)

const CommunitySeats = 4

type Status struct {
	Edition   string
	Licensee  string
	Features  []string
	ExpiresAt time.Time
	Seats     int
}

type License interface {
	Status() Status
	Has(Feature) bool
}

var Activate func() string

var (
	mu       sync.RWMutex
	license  License
	loadOnce sync.Once
	loaded   string
)

func Load() string {
	loadOnce.Do(func() {
		if Activate != nil {
			loaded = Activate()
		}
	})
	return loaded
}

func SetLicense(l License) {
	mu.Lock()
	defer mu.Unlock()
	license = l
}

func Installed() License { return current() }

func current() License {
	mu.RLock()
	defer mu.RUnlock()
	return license
}

func Has(f Feature) bool {
	l := current()
	return l != nil && l.Has(f)
}

func Current() Status {
	l := current()
	if l == nil {
		return Status{Edition: Community, Features: []string{}}
	}
	return l.Status()
}
