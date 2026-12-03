package config

import (
	"testing"
	"time"
)

func TestParseTrafficReset(t *testing.T) {
	for raw, want := range map[string]TrafficReset{"": {}, "mon 00:00": {}, "suN 23:30": {6, 23, 30}, " TUE 01:09 ": {1, 1, 9}, "FRI 12:08": {4, 12, 8}} {
		if got, err := parseTrafficReset(raw); err != nil || got != want {
			t.Errorf("%q: %+v, %v，期望 %+v", raw, got, err, want)
		}
	}
	for _, raw := range []string{"monday 00:00", "wed 25:00", "fri 00:60", "foo 12:01", "sat 2:01", "thu 01:02:03", "mon 00:00 x", "mon"} {
		if _, err := parseTrafficReset(raw); err == nil || err.Error() != "FOLIO_TRAFFIC_RESET 必须形如 mon 00:00" {
			t.Errorf("接受无效时刻 %q：%v", raw, err)
		}
	}
}

func TestTrafficResetBoundaries(t *testing.T) {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct{ schedule, now, start, next string }{
		{"mon 04:00", "2026-11-30 03:59", "2026-11-23T04:00:00-05:00", "2026-11-30T04:00:00-05:00"},
		{"mon 04:00", "2026-11-30 04:00", "2026-11-30T04:00:00-05:00", "2026-12-07T04:00:00-05:00"},
		{"sun 23:30", "2027-01-01 00:00", "2026-12-27T23:30:00-05:00", "2027-01-03T23:30:00-05:00"},
		{"sun 23:30", "2027-01-04 07:00", "2027-01-03T23:30:00-05:00", "2027-01-10T23:30:00-05:00"},
		{"sun 22:00", "2026-03-08 21:59", "2026-03-01T22:00:00-05:00", "2026-03-08T22:00:00-04:00"},
	} {
		now, err := time.ParseInLocation("2006-01-02 15:04", tt.now, loc)
		if err != nil {
			t.Fatal(err)
		}
		schedule, err := parseTrafficReset(tt.schedule)
		if err != nil {
			t.Fatal(err)
		}
		start, next := schedule.Boundaries(now)
		if start.Format(time.RFC3339) != tt.start || next.Format(time.RFC3339) != tt.next {
			t.Errorf("%s：%v–%v", tt.now, start, next)
		}
	}
}
