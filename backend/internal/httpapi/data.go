package httpapi

import (
	"archive/zip"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"folio/internal/auth"
	"folio/internal/sharing"
	"folio/internal/storage"
)

const eraseDelay = time.Minute
const eraseValidity = 5 * time.Minute

type eraseChallenge struct {
	mu    sync.Mutex
	proof string
	csrf  string
	at    time.Time
}

func (c *eraseChallenge) issue(csrf string, now time.Time) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.proof, c.csrf, c.at = rand.Text(), csrf, now
	return c.proof
}

func (c *eraseChallenge) consume(proof, csrf string, now time.Time) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	age := now.Sub(c.at)
	if proof == "" || proof != c.proof || csrf != c.csrf || age < eraseDelay || age > eraseValidity {
		return false
	}
	c.proof, c.csrf, c.at = "", "", time.Time{}
	return true
}

func eraseConflict(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	writeError(w, 409, "operation_in_progress", "账号数据正在抹除或工作区有其他操作在进行，请稍后重试", nil)
}

func (a *Accounts) guardAccount(w http.ResponseWriter, id int64) (func(), bool) {
	entry, release, err := a.acquire(id)
	if err != nil {
		userError(w, err)
		return nil, false
	}
	if !entry.gate.TryRLock() {
		release()
		eraseConflict(w)
		return nil, false
	}
	return func() { entry.gate.RUnlock(); release() }, true
}

func (a *api) registerData(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/workspace/archive", a.protect(a.archiveWorkspace))
	mux.HandleFunc("POST /api/v1/user/erase/verify", a.protect(func(w http.ResponseWriter, r *http.Request) { a.eraseData(w, r, true) }))
	mux.HandleFunc("POST /api/v1/user/erase", a.protect(func(w http.ResponseWriter, r *http.Request) { a.eraseData(w, r, false) }))
}

type archiveResponse struct {
	w       http.ResponseWriter
	started bool
}

func (w *archiveResponse) Write(data []byte) (int, error) {
	w.started = true
	return w.w.Write(data)
}

func (a *api) archiveWorkspace(w http.ResponseWriter, r *http.Request) {
	if a.Workspace == nil {
		writeError(w, 503, "workspace_unavailable", "工作区暂时不可用", nil)
		return
	}
	if r.Header.Get("X-Folio-Traffic-Check") == "1" {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	p, _, err := authenticateRequest(a.Auth, r)
	if err != nil {
		writeError(w, 401, "unauthenticated", "请重新登录", nil)
		return
	}
	now := time.Now
	if a.System != nil {
		now = a.System.now
	}
	date := now().Format("20060102")
	name := "folio-" + p.Username + "-" + date + ".zip"
	disposition := "attachment; filename=" + strconv.Quote(name)
	if extended := mime.FormatMediaType("attachment", map[string]string{"filename": name}); strings.HasPrefix(extended, "attachment; filename*=") {
		disposition = `attachment; filename="folio-` + date + `.zip"` + strings.TrimPrefix(extended, "attachment")
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", disposition)
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return
	}
	stream := &archiveResponse{w: w}
	z := zip.NewWriter(stream)
	err = a.Workspace.WalkArchive(r.Context(), func(name string, source io.Reader) error {
		entry, err := z.Create(name)
		if err == nil && source != nil {
			_, err = io.Copy(entry, source)
		}
		return err
	})
	if err == nil {
		err = z.Close()
	}
	if err != nil {
		if stream.started {
			if r.Context().Err() == nil {
				log.Printf("工作区导出中断：%v", err)
			}
			// 不向已经开始的 ZIP 追加错误 JSON 或成功结束 HTTP 流。
			panic(http.ErrAbortHandler)
		}
		w.Header().Del("Content-Disposition")
		storageError(w, err)
	}
}

func (a *api) eraseData(w http.ResponseWriter, r *http.Request, verify bool) {
	if a.System == nil || a.Workspace == nil {
		writeError(w, 503, "workspace_unavailable", "工作区暂时不可用", nil)
		return
	}
	p, err := a.Auth.Authenticate(sessionToken(r))
	if err != nil {
		writeError(w, 401, "unauthenticated", "请重新登录", nil)
		return
	}
	var input struct {
		Password string `json:"password"`
		Proof    string `json:"proof,omitempty"`
	}
	if !decodeJSON(w, r, 8192, &input) {
		return
	}
	if len(input.Password) > 1024 {
		writeError(w, 400, "invalid_request", "密码过长", nil)
		return
	}
	entry, err := a.System.get(p.ID)
	if err != nil {
		userError(w, err)
		return
	}
	changed := false
	if !verify {
		if !entry.gate.TryLock() {
			eraseConflict(w)
			return
		}
		defer func() {
			entry.gate.Unlock()
			if changed {
				entry.events.publish(nil)
			}
		}()
		if !entry.erase.consume(input.Proof, p.CSRF, a.System.now()) {
			writeError(w, 403, "erase_not_verified", "抹除确认无效，请重新验证密码并等待倒计时结束", nil)
			return
		}
	}
	switch err = a.Auth.VerifyPassword(p.ID, input.Password); {
	case errors.Is(err, auth.ErrCredentials):
		writeError(w, 403, "invalid_password", "当前密码不正确", nil)
		return
	case errors.Is(err, auth.ErrRateLimited):
		w.Header().Set("Retry-After", "600")
		writeError(w, 429, "rate_limited", err.Error(), nil)
		return
	case err != nil:
		userError(w, err)
		return
	}
	if verify {
		writeJSON(w, 200, map[string]string{"proof": entry.erase.issue(p.CSRF, a.System.now())})
		return
	}
	// 一旦开始删除，不因浏览器断开而放弃剩余清理；数据库记录在同一事务内删除。
	changed = true
	err = a.Shares.WithEraseLock(p.ID, func() error {
		if err := entry.store.EraseData(); err != nil {
			return fmt.Errorf("删除工作区文件：%w", err)
		}
		return a.System.traffic.eraseAccount(p.ID, func(tx *sql.Tx) error {
			return errors.Join(storage.DeleteOwnerHistory(tx, p.ID), sharing.DeleteOwnerRecords(tx, p.ID))
		})
	})
	if err == nil {
		err = entry.index.Erase()
	}
	if err != nil {
		log.Printf("账号 %d 抹除未完成：%v", p.ID, err)
		writeError(w, 500, "erase_failed", "抹除未完成，部分数据可能已删除；请检查工作区和服务日志后重试", nil)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
