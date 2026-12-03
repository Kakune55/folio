package httpapi

import (
	"database/sql"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"sync"
	"time"

	"folio/internal/config"
)

type trafficCategory string

const (
	trafficNotes       trafficCategory = "notes"
	trafficAttachments trafficCategory = "attachments"
	trafficShares      trafficCategory = "shares"
	trafficExports     trafficCategory = "exports"
	trafficAPI         trafficCategory = "api"
)

var trafficCategories = [...]trafficCategory{trafficNotes, trafficAttachments, trafficShares, trafficExports, trafficAPI}

type trafficKey struct {
	accountID int64
	week      string
}

type trafficUsage struct {
	Used       int64                     `json:"used"`
	Quota      int64                     `json:"quota"`
	ResetAt    time.Time                 `json:"resetAt"`
	Categories map[trafficCategory]int64 `json:"categories"`
}

type trafficMeter struct {
	db      *sql.DB
	now     func() time.Time
	resetAt config.TrafficReset
	mu      sync.Mutex
	pending map[trafficKey]map[trafficCategory]int64
}

func newTrafficMeter(db *sql.DB, now func() time.Time, reset config.TrafficReset) *trafficMeter {
	return &trafficMeter{db: db, now: now, resetAt: reset, pending: make(map[trafficKey]map[trafficCategory]int64)}
}

const trafficWeek = "2006-01-02T15:04"

func (t *trafficMeter) add(accountID int64, category trafficCategory, n int) {
	if accountID == 0 || n == 0 {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	start, _ := t.resetAt.Boundaries(t.now())
	key := trafficKey{accountID, start.Format(trafficWeek)}
	if t.pending[key] == nil {
		t.pending[key] = make(map[trafficCategory]int64)
	}
	t.pending[key][category] += int64(n)
}

func (t *trafficMeter) usage(accountID, quota int64, now time.Time) (trafficUsage, error) {
	start, next := t.resetAt.Boundaries(now)
	usage := trafficUsage{Quota: quota, ResetAt: next, Categories: make(map[trafficCategory]int64, len(trafficCategories))}
	key := trafficKey{accountID, start.Format(trafficWeek)}
	t.mu.Lock()
	defer t.mu.Unlock()
	rows, err := t.db.Query(`SELECT category, bytes FROM traffic_usage WHERE account_id=? AND week=?`, key.accountID, key.week)
	if err != nil {
		return usage, err
	}
	defer rows.Close()
	for rows.Next() {
		var category trafficCategory
		var bytes int64
		if err := rows.Scan(&category, &bytes); err != nil {
			return usage, err
		}
		usage.Categories[category] = bytes
	}
	for _, category := range trafficCategories {
		usage.Categories[category] += t.pending[key][category]
		usage.Used += usage.Categories[category]
	}
	return usage, rows.Err()
}

func (t *trafficMeter) flush() error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.pending) == 0 {
		return nil
	}
	// 保留当前周和此前七周。清理与增量落库在同一事务内。
	start, _ := t.resetAt.Boundaries(t.now().AddDate(0, 0, -7*7))
	oldest := start.Format(trafficWeek)
	tx, err := t.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for key, categories := range t.pending {
		if key.week < oldest {
			continue
		}
		for category, bytes := range categories {
			if _, err := tx.Exec(`INSERT INTO traffic_usage(account_id,week,category,bytes) VALUES(?,?,?,?)
 ON CONFLICT(account_id,week,category) DO UPDATE SET bytes=traffic_usage.bytes+excluded.bytes`, key.accountID, key.week, category, bytes); err != nil {
				return err
			}
		}
	}
	if _, err = tx.Exec(`DELETE FROM traffic_usage WHERE week<?`, oldest); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	clear(t.pending)
	return nil
}

func (t *trafficMeter) reset(accountID int64) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	start, _ := t.resetAt.Boundaries(t.now())
	key := trafficKey{accountID, start.Format(trafficWeek)}
	if _, err := t.db.Exec(`DELETE FROM traffic_usage WHERE account_id=? AND week=?`, key.accountID, key.week); err != nil {
		return err
	}
	delete(t.pending, key)
	return nil
}

func (t *trafficMeter) eraseAccount(accountID int64, erase func(*sql.Tx) error) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	tx, err := t.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = erase(tx); err != nil {
		return err
	}
	if _, err = tx.Exec("DELETE FROM traffic_usage WHERE account_id=?", accountID); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	for key := range t.pending {
		if key.accountID == accountID {
			delete(t.pending, key)
		}
	}
	return nil
}

func (t *trafficMeter) run(stop <-chan struct{}, done chan<- struct{}) {
	defer close(done)
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-stop:
			return
		case <-ticker.C:
			if err := t.flush(); err != nil {
				log.Printf("流量用量落库失败，将在下次重试：%v", err)
			}
		}
	}
}

func trafficResetRemaining(d time.Duration) string {
	minutes := int((max(d, 1) + time.Minute - 1) / time.Minute)
	if days := minutes / 1440; days > 0 {
		if hours := minutes / 60 % 24; hours > 0 {
			return fmt.Sprintf("%d天%dh", days, hours)
		}
		return fmt.Sprintf("%d天", days)
	}
	if hours := minutes / 60; hours > 0 {
		if rest := minutes % 60; rest > 0 {
			return fmt.Sprintf("%dh%dmin", hours, rest)
		}
		return fmt.Sprintf("%dh", hours)
	}
	return fmt.Sprintf("%dmin", minutes)
}

func (t *trafficMeter) limit(accountID, quota int64) (time.Duration, error) {
	if t == nil || quota == 0 {
		return 0, nil
	}
	now := t.now()
	usage, err := t.usage(accountID, quota, now)
	if err != nil || usage.Used < quota {
		return 0, err
	}
	return usage.ResetAt.Sub(now), nil
}

func (a *api) trafficMeter() *trafficMeter {
	if a.System == nil {
		return nil
	}
	return a.System.traffic
}

func trafficProblem(remaining time.Duration, err error) *mcpProblem {
	if err != nil {
		log.Printf("流量用量读取失败：%v", err)
		return &mcpProblem{status: 503, code: "internal_error", message: "用量读取失败，请重试"}
	}
	if remaining > 0 {
		return &mcpProblem{status: 429, code: "traffic_exceeded", message: "流量耗尽，于 " + trafficResetRemaining(remaining) + " 后重置"}
	}
	return nil
}

func (t *trafficMeter) allow(w http.ResponseWriter, id, quota int64, public bool) bool {
	remaining, err := t.limit(id, quota)
	problem := trafficProblem(remaining, err)
	if problem == nil {
		return true
	}
	writeTrafficProblem(w, problem, remaining, public)
	return false
}

func writeTrafficProblem(w http.ResponseWriter, problem *mcpProblem, remaining time.Duration, public bool) {
	message := problem.message
	if public {
		message = "分享暂时不可用"
	} else if remaining > 0 {
		w.Header().Set("Retry-After", strconv.FormatInt(int64((remaining+time.Second-1)/time.Second), 10))
	}
	writeError(w, problem.status, problem.code, message, nil)
}

func privateTrafficCategory(pattern string) (trafficCategory, bool) {
	switch pattern {
	case "POST /api/v1/uploads", "GET /api/v1/files/download", "GET /api/v1/files/preview":
		return trafficAttachments, true
	case "GET /api/v1/exports", "GET /api/v1/exports/image", "GET /api/v1/workspace/archive":
		return trafficExports, true
	case "POST /api/v1/shares", "PUT /api/v1/shares/{id}":
		return trafficNotes, true
	default:
		return trafficNotes, false
	}
}
