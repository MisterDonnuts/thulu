package evidence

import (
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/automation"
)

const (
	ModePick = "pick"
	ModeAll  = "all"
)

// When a collection runs. CollectionOnTask is reserved: per-task collections are not in this release.
const (
	CollectionOnDeploy   = "deploy"
	CollectionOnSchedule = "schedule"
	CollectionManual     = "manual"
	CollectionOnTask     = "task"
)

const (
	OnFailTask = "task"
	OnFailWarn = "warn"
)

const (
	PresetDaily    = "daily"
	PresetWeekdays = "weekdays"
	PresetMondays  = "mondays"
)

const maxCollectionName = 80

// A schedule the token menu can say in words; any other cron shows as text.
type Preset struct {
	Days string `json:"days"`
	Time string `json:"time"`
}

var presetDow = map[string]string{"*": PresetDaily, "1-5": PresetWeekdays, "1": PresetMondays}

// PresetFromCron reads "M H * * *", "M H * * 1-5" and "M H * * 1"; nil for anything else.
func PresetFromCron(expr string) *Preset {
	f := strings.Fields(expr)
	if len(f) != 5 || f[2] != "*" || f[3] != "*" {
		return nil
	}
	days, ok := presetDow[f[4]]
	if !ok {
		return nil
	}
	m, err1 := strconv.Atoi(f[0])
	h, err2 := strconv.Atoi(f[1])
	if err1 != nil || err2 != nil || m < 0 || m > 59 || h < 0 || h > 23 {
		return nil
	}
	return &Preset{Days: days, Time: fmt.Sprintf("%02d:%02d", h, m)}
}

func CronFromPreset(p Preset) (string, error) {
	var dow string
	for k, v := range presetDow {
		if v == p.Days {
			dow = k
		}
	}
	if dow == "" {
		return "", apperr.Invalid("evidence.errors.preset_invalid")
	}
	t, err := time.Parse("15:04", strings.TrimSpace(p.Time))
	if err != nil {
		return "", apperr.Invalid("evidence.errors.preset_invalid")
	}
	return fmt.Sprintf("%d %d * * %s", t.Minute(), t.Hour(), dow), nil
}

// NextRun is the next time a cron fires after from; nil when it does not parse.
func NextRun(expr, tz string, from time.Time) *time.Time {
	if strings.TrimSpace(expr) == "" {
		return nil
	}
	if tz == "" {
		tz = "UTC"
	}
	sch, err := automation.ParseCron(expr, tz)
	if err != nil {
		return nil
	}
	next, err := sch.Next(from)
	if err != nil || next.IsZero() {
		return nil
	}
	u := next.UTC()
	return &u
}

func validTZ(tz string) string {
	tz = strings.TrimSpace(tz)
	if tz == "" {
		return "UTC"
	}
	if _, err := time.LoadLocation(tz); err != nil {
		return "UTC"
	}
	return tz
}

func normalizeCollectionName(name string) (string, error) {
	name = strings.Join(strings.Fields(name), " ")
	if name == "" {
		return "", apperr.Invalid("evidence.errors.collection_name_required")
	}
	if utf8.RuneCountInString(name) > maxCollectionName {
		return "", apperr.Invalid("evidence.errors.collection_name_too_long", "max", maxCollectionName)
	}
	return name, nil
}

// validateCollection checks everything but the environments and members, which need the store.
func validateCollection(c *Collection) error {
	var err error
	if c.Name, err = normalizeCollectionName(c.Name); err != nil {
		return err
	}
	switch c.Mode {
	case ModePick, ModeAll:
	default:
		return apperr.Invalid("evidence.errors.collection_mode_invalid", "mode", c.Mode)
	}
	switch c.Trigger {
	case CollectionOnDeploy, CollectionOnSchedule, CollectionManual:
	case CollectionOnTask:
		return apperr.Invalid("evidence.errors.trigger_task_deferred")
	default:
		return apperr.Invalid("evidence.errors.collection_trigger_invalid", "trigger", c.Trigger)
	}
	switch c.OnFail {
	case OnFailTask, OnFailWarn:
	default:
		return apperr.Invalid("evidence.errors.collection_on_fail_invalid", "on_fail", c.OnFail)
	}
	c.ScheduleTZ = strings.TrimSpace(c.ScheduleTZ)
	if c.ScheduleTZ == "" {
		c.ScheduleTZ = "UTC"
	}
	c.Schedule = strings.TrimSpace(c.Schedule)
	if c.Trigger != CollectionOnSchedule {
		c.Schedule = ""
		return nil
	}
	if c.Schedule == "" {
		return apperr.Invalid("evidence.errors.collection_schedule_required")
	}
	if _, err = automation.ParseCron(c.Schedule, c.ScheduleTZ); err != nil {
		return apperr.WrapKind(apperr.KindInvalid, err, "evidence.errors.schedule_invalid", "schedule", c.Schedule)
	}
	return nil
}

func repoShortName(repo string) string {
	if i := strings.LastIndex(repo, "/"); i >= 0 {
		return repo[i+1:]
	}
	return repo
}
