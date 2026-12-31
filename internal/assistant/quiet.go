package assistant

import (
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

const clock = "15:04"

func ValidQuiet(start, end, tz string) error {
	if start == "" && end == "" {
		return nil
	}
	_, errStart := time.Parse(clock, start)
	_, errEnd := time.Parse(clock, end)
	if errStart != nil || errEnd != nil || start == end {
		return apperr.Invalid("assistant.errors.bad_quiet_hours")
	}
	if _, err := time.LoadLocation(tz); err != nil || tz == "" {
		return apperr.Invalid("assistant.errors.bad_timezone", "timezone", tz)
	}
	return nil
}

func (c *Config) QuietUntil(now time.Time) (time.Time, bool) {
	if ValidQuiet(c.QuietStart, c.QuietEnd, c.Timezone) != nil || c.QuietStart == "" {
		return time.Time{}, false
	}
	loc, err := time.LoadLocation(c.Timezone)
	if err != nil {
		return time.Time{}, false
	}
	local := now.In(loc)
	hhmm := local.Format(clock)
	overnight := c.QuietStart > c.QuietEnd
	switch {
	case overnight && hhmm < c.QuietStart && hhmm >= c.QuietEnd:
		return time.Time{}, false
	case !overnight && (hhmm < c.QuietStart || hhmm >= c.QuietEnd):
		return time.Time{}, false
	}
	endClock, err := time.Parse(clock, c.QuietEnd)
	if err != nil {
		return time.Time{}, false
	}
	end := time.Date(local.Year(), local.Month(), local.Day(), endClock.Hour(), endClock.Minute(), 0, 0, loc)
	if hhmm >= c.QuietEnd {
		end = end.AddDate(0, 0, 1)
	}
	return end, true
}
