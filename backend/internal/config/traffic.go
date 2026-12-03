package config

import (
	"errors"
	"strings"
	"time"
)

type TrafficReset struct {
	DaysFromMonday int
	Hour, Minute   int
}

func parseTrafficReset(raw string) (TrafficReset, error) {
	if strings.TrimSpace(raw) == "" {
		return TrafficReset{}, nil
	}
	parts := strings.Fields(raw)
	if len(parts) == 2 && len(parts[1]) == 5 {
		if clock, err := time.Parse("15:04", parts[1]); err == nil {
			for day, name := range [...]string{"mon", "tue", "wed", "thu", "fri", "sat", "sun"} {
				if strings.EqualFold(name, parts[0]) {
					return TrafficReset{day, clock.Hour(), clock.Minute()}, nil
				}
			}
		}
	}
	return TrafficReset{}, errors.New("FOLIO_TRAFFIC_RESET 必须形如 mon 00:00")
}

// Boundaries 使用本地日历构造边界，跨夏令时的周不一定有 168 小时。
func (r TrafficReset) Boundaries(now time.Time) (start, next time.Time) {
	y, m, day := now.Date()
	days := (int(now.Weekday()) + 13 - r.DaysFromMonday) % 7
	at := func(offset int) time.Time {
		return time.Date(y, m, day-days+offset, r.Hour, r.Minute, 0, 0, now.Location())
	}
	if start = at(0); now.Before(start) {
		return at(-7), start
	}
	return start, at(7)
}
