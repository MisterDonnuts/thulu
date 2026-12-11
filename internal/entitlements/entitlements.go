package entitlements

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"strings"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	dbpkg "github.com/MisterDonnuts/thulu/internal/db"
	"github.com/MisterDonnuts/thulu/internal/migrate"
)

type Plan string

const (
	PlanTrial      Plan = "trial"
	PlanStarter    Plan = "starter"
	PlanTeam       Plan = "team"
	PlanEnterprise Plan = "enterprise"
	PlanSelfHosted Plan = "self-hosted"
	PlanInactive   Plan = "inactive"

	// Legacy plan names still found in stored rows: free reads as a trial, business as Team.
	PlanFree     Plan = "free"
	PlanBusiness Plan = "business"
)

const GiB int64 = 1 << 30

const (
	TrialAgents                = 2
	TrialHours                 = 50
	TrialDays                  = 30
	StarterAgents              = 2
	HoursPerAgent              = 100
	AgentsPerNode              = 8
	ExtraHourUSD               = 0.05
	DefaultExtraCapPerAgentUSD = 5.0
	legacyBusinessAgents       = 15
	defaultTeamAgents          = 2
	defaultEnterpriseAgents    = 8
)

// A limit of 0 means unlimited.
type Entitlement struct {
	WorkspaceID       string `json:"workspace_id"`
	Plan              Plan   `json:"plan"`
	SeatLimit         int    `json:"seat_limit"`
	ConcurrencyLimit  int    `json:"concurrency_limit"`
	HourQuotaMonthly  int    `json:"hour_quota_monthly"`
	Nodes             int    `json:"nodes,omitempty"`
	StorageQuotaBytes int64  `json:"storage_quota_bytes"`
	// 0 = no extra hours: launches stop at the included hours. Negative = the plan's default.
	ExtraHoursCapUSD float64   `json:"extra_hours_cap_usd"`
	TrialEndsAt      time.Time `json:"trial_ends_at,omitzero"`
	Features         []string  `json:"features,omitempty"`
	UpdatedAt        time.Time `json:"updated_at,omitzero"`
}

func DefaultFor(plan Plan) Entitlement { return ForPlan(plan, 0, 0) }

func ForPlan(plan Plan, agents, nodes int) Entitlement {
	agents = max(agents, 0)
	nodes = max(nodes, 0)
	switch plan {
	case PlanTrial, PlanFree:
		return Entitlement{Plan: plan, SeatLimit: 4, ConcurrencyLimit: TrialAgents,
			HourQuotaMonthly: TrialHours, StorageQuotaBytes: 2 * GiB, ExtraHoursCapUSD: -1,
			Features: []string{"audit_export"}}
	case PlanStarter:
		a := max(agents, StarterAgents)
		return Entitlement{Plan: plan, SeatLimit: 4, ConcurrencyLimit: a, HourQuotaMonthly: HoursPerAgent * a,
			StorageQuotaBytes: 20*GiB + int64(a-StarterAgents)*10*GiB, ExtraHoursCapUSD: -1}
	case PlanTeam, PlanBusiness:
		a := agents
		if a == 0 {
			a = defaultTeamAgents
			if plan == PlanBusiness {
				a = legacyBusinessAgents
			}
		}
		return Entitlement{Plan: plan, ConcurrencyLimit: a, HourQuotaMonthly: HoursPerAgent * a,
			StorageQuotaBytes: int64(a) * 10 * GiB, ExtraHoursCapUSD: -1,
			Features: []string{"audit_export"}}
	case PlanEnterprise:
		if nodes > 0 {
			return Entitlement{Plan: plan, ConcurrencyLimit: AgentsPerNode * nodes, Nodes: nodes,
				StorageQuotaBytes: int64(nodes) * 100 * GiB, ExtraHoursCapUSD: -1, Features: []string{"audit_export"}}
		}
		// The shared cluster never comes without an hour cap: one tenant's unlimited is everyone
		// else's queue.
		a := agents
		if a == 0 {
			a = defaultEnterpriseAgents
		}
		return Entitlement{Plan: plan, ConcurrencyLimit: a, HourQuotaMonthly: HoursPerAgent * a,
			StorageQuotaBytes: int64(a) * 10 * GiB, ExtraHoursCapUSD: -1,
			Features: []string{"audit_export"}}
	case PlanInactive:
		return Entitlement{Plan: plan, SeatLimit: 4, ConcurrencyLimit: 1, StorageQuotaBytes: 2 * GiB,
			ExtraHoursCapUSD: -1}
	default:
		return Entitlement{Plan: PlanSelfHosted}
	}
}

func KnownPlan(p Plan) bool {
	switch p {
	case PlanTrial, PlanStarter, PlanTeam, PlanEnterprise, PlanSelfHosted, PlanInactive,
		PlanFree, PlanBusiness:
		return true
	}
	return false
}

func (p Plan) isTrial() bool { return p == PlanTrial || p == PlanFree }

func (e Entitlement) ExtraCap() float64 {
	switch {
	case e.Plan.isTrial() || e.Plan == PlanInactive:
		return 0
	case e.ExtraHoursCapUSD < 0:
		return DefaultExtraCapPerAgentUSD * float64(max(e.ConcurrencyLimit, 1))
	}
	return e.ExtraHoursCapUSD
}

type Store struct {
	db          *sql.DB
	defaultPlan Plan
	exempt      string
	now         func() time.Time
}

func (s *Store) rb(q string) string { return dbpkg.Rebind(q) }

// Never change: the name keys the migration history.
const MigrationComponent = "entitlements"

// Append only; a published migration never changes.
func Migrations(_ migrate.Inspector) ([]migrate.Migration, error) {
	return []migrate.Migration{
		{ID: 1, SQL: `CREATE TABLE IF NOT EXISTS workspace_entitlements (
			workspace_id      TEXT PRIMARY KEY,
			plan              TEXT NOT NULL,
			seat_limit        INTEGER NOT NULL DEFAULT 0,
			concurrency_limit INTEGER NOT NULL DEFAULT 0,
			run_quota_monthly INTEGER NOT NULL DEFAULT 0,
			features          TEXT NOT NULL DEFAULT '[]',
			updated_at        TIMESTAMP NOT NULL
		)`},
		{ID: 2, SQL: `ALTER TABLE workspace_entitlements
			ADD COLUMN IF NOT EXISTS storage_quota_bytes BIGINT NOT NULL DEFAULT -1`},
		{ID: 3, SQL: `CREATE TABLE IF NOT EXISTS workspace_run_usage (
			workspace_id TEXT NOT NULL,
			period       TEXT NOT NULL,
			runs         INTEGER NOT NULL DEFAULT 0,
			PRIMARY KEY (workspace_id, period)
		)`},
		// run_quota_monthly and workspace_run_usage stay for databases that roll back; nothing reads them.
		// -1 in extra_hours_cap_cents means the plan's default.
		{ID: 4, SQL: `ALTER TABLE workspace_entitlements
			ADD COLUMN IF NOT EXISTS hour_quota_monthly INTEGER NOT NULL DEFAULT -1,
			ADD COLUMN IF NOT EXISTS nodes INTEGER NOT NULL DEFAULT 0,
			ADD COLUMN IF NOT EXISTS extra_hours_cap_cents INTEGER NOT NULL DEFAULT -1,
			ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ,
			ADD COLUMN IF NOT EXISTS billing_customer TEXT NOT NULL DEFAULT ''`},
		// warned_pct is the highest usage notice already sent this month; reported_at marks the month as
		// billed. included_hours and cap_cents keep the month's plan terms (-1 = not seen), so a workspace
		// that cancels mid-month is billed by the plan it had.
		{ID: 5, SQL: `CREATE TABLE IF NOT EXISTS workspace_hour_usage (
			workspace_id   TEXT NOT NULL,
			period         TEXT NOT NULL,
			seconds        BIGINT NOT NULL DEFAULT 0,
			warned_pct     INTEGER NOT NULL DEFAULT 0,
			reported_at    TIMESTAMPTZ,
			included_hours INTEGER NOT NULL DEFAULT -1,
			cap_cents      INTEGER NOT NULL DEFAULT -1,
			PRIMARY KEY (workspace_id, period)
		)`},
		// How far each pod's time is already counted, so a restart or a second tick never counts the
		// same seconds twice.
		{ID: 6, SQL: `CREATE TABLE IF NOT EXISTS pod_meter (
			pod_key         TEXT PRIMARY KEY,
			workspace_id    TEXT NOT NULL,
			accounted_until TIMESTAMPTZ NOT NULL
		)`},
	}, nil
}

func NewStore(db *sql.DB, defaultPlan Plan) (*Store, error) {
	migrations, err := Migrations(migrate.DBInspector(context.Background(), db))
	if err == nil {
		err = migrate.Run(context.Background(), db, MigrationComponent, migrations)
	}
	if err != nil {
		return nil, apperr.Wrap(err, "entitlements.errors.schema")
	}
	if defaultPlan == "" {
		defaultPlan = PlanSelfHosted
	}
	return &Store{db: db, defaultPlan: defaultPlan, now: time.Now}, nil
}

func (s *Store) ExemptWorkspace(workspaceID string) *Store {
	s.exempt = strings.TrimSpace(workspaceID)
	return s
}

func (s *Store) SetClock(now func() time.Time) { s.now = now }

func (s *Store) Get(workspaceID string) (Entitlement, error) {
	var (
		e            Entitlement
		featuresJSON string
	)
	row := s.db.QueryRowContext(context.Background(), s.rb(
		`SELECT workspace_id, plan, seat_limit, concurrency_limit, hour_quota_monthly, nodes,
		        storage_quota_bytes, extra_hours_cap_cents, trial_ends_at, features, updated_at
		 FROM workspace_entitlements WHERE workspace_id = ?`), workspaceID)
	var (
		capCents int
		trialEnd sql.NullTime
	)
	err := row.Scan(&e.WorkspaceID, &e.Plan, &e.SeatLimit, &e.ConcurrencyLimit,
		&e.HourQuotaMonthly, &e.Nodes, &e.StorageQuotaBytes, &capCents, &trialEnd, &featuresJSON, &e.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		plan := s.defaultPlan
		if s.exempt != "" && workspaceID == s.exempt {
			plan = PlanSelfHosted
		}
		def := DefaultFor(plan)
		def.WorkspaceID = workspaceID
		return def, nil
	}
	if err != nil {
		return Entitlement{}, err
	}
	def := ForPlan(e.Plan, e.ConcurrencyLimit, e.Nodes)
	if e.StorageQuotaBytes < 0 {
		e.StorageQuotaBytes = def.StorageQuotaBytes
	}
	if e.HourQuotaMonthly < 0 {
		e.HourQuotaMonthly = def.HourQuotaMonthly
	}
	e.ExtraHoursCapUSD = -1
	if capCents >= 0 {
		e.ExtraHoursCapUSD = float64(capCents) / 100
	}
	if trialEnd.Valid {
		e.TrialEndsAt = trialEnd.Time.UTC()
	}
	if jsonErr := json.Unmarshal([]byte(featuresJSON), &e.Features); jsonErr != nil {
		e.Features = nil
	}
	return e, nil
}

func (s *Store) SetPlan(workspaceID string, plan Plan) error {
	return s.ApplyPlan(workspaceID, plan, 0, 0)
}

func (s *Store) ApplyPlan(workspaceID string, plan Plan, agents, nodes int) error {
	current, err := s.Get(workspaceID)
	if err != nil {
		return err
	}
	e := ForPlan(plan, agents, nodes)
	e.WorkspaceID = workspaceID
	if current.ExtraHoursCapUSD >= 0 && !plan.isTrial() {
		e.ExtraHoursCapUSD = current.ExtraHoursCapUSD
	}
	e.TrialEndsAt = current.TrialEndsAt
	if err := s.Set(e); err != nil {
		return err
	}
	if e.HourQuotaMonthly > current.HourQuotaMonthly && current.HourQuotaMonthly > 0 {
		return s.rearmNotices(workspaceID)
	}
	return nil
}

func (s *Store) rearmNotices(workspaceID string) error {
	period, _ := s.period()
	_, err := s.db.ExecContext(context.Background(), s.rb(
		`UPDATE workspace_hour_usage SET warned_pct = 0 WHERE workspace_id = ? AND period = ?`),
		workspaceID, period)
	return err
}

func (s *Store) SetExtraHoursCap(workspaceID string, usd float64) error {
	if usd < 0 {
		return apperr.Invalid("entitlements.errors.negative_cap")
	}
	e, err := s.Get(workspaceID)
	if err != nil {
		return err
	}
	e.ExtraHoursCapUSD = usd
	return s.Set(e)
}

func (s *Store) SetBillingCustomer(workspaceID, customer string) error {
	_, err := s.db.ExecContext(context.Background(), s.rb(
		`UPDATE workspace_entitlements SET billing_customer = ? WHERE workspace_id = ?`),
		strings.TrimSpace(customer), workspaceID)
	return err
}

func (s *Store) DeleteByWorkspace(workspaceID string) error {
	if _, err := s.db.ExecContext(context.Background(),
		s.rb(`DELETE FROM workspace_entitlements WHERE workspace_id = ?`), workspaceID); err != nil {
		return err
	}
	for _, table := range []string{"workspace_run_usage", "workspace_hour_usage", "pod_meter"} {
		if _, err := s.db.ExecContext(context.Background(),
			s.rb(`DELETE FROM `+table+` WHERE workspace_id = ?`), workspaceID); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) Set(e Entitlement) error {
	if e.WorkspaceID == "" {
		return apperr.Invalid("entitlements.errors.workspace_id_required")
	}
	featuresJSON, err := json.Marshal(e.Features)
	if err != nil {
		return apperr.Wrap(err, "entitlements.errors.marshal_features")
	}
	capCents := -1
	if e.ExtraHoursCapUSD >= 0 {
		capCents = int(math.Round(e.ExtraHoursCapUSD * 100))
	}
	var trialEnd any
	if !e.TrialEndsAt.IsZero() {
		trialEnd = e.TrialEndsAt.UTC()
	}
	_, err = s.db.ExecContext(context.Background(), s.rb(
		`INSERT INTO workspace_entitlements
		   (workspace_id, plan, seat_limit, concurrency_limit, hour_quota_monthly, nodes,
		    storage_quota_bytes, extra_hours_cap_cents, trial_ends_at, features, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(workspace_id) DO UPDATE SET
		   plan = excluded.plan, seat_limit = excluded.seat_limit,
		   concurrency_limit = excluded.concurrency_limit,
		   hour_quota_monthly = excluded.hour_quota_monthly, nodes = excluded.nodes,
		   storage_quota_bytes = excluded.storage_quota_bytes,
		   extra_hours_cap_cents = excluded.extra_hours_cap_cents,
		   trial_ends_at = excluded.trial_ends_at,
		   features = excluded.features, updated_at = excluded.updated_at`),
		e.WorkspaceID, e.Plan, e.SeatLimit, e.ConcurrencyLimit, max(e.HourQuotaMonthly, 0), max(e.Nodes, 0),
		max(e.StorageQuotaBytes, 0), capCents, trialEnd, string(featuresJSON), time.Now().UTC(),
	)
	return err
}
