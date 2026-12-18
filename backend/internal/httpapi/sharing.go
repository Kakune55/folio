package httpapi

import (
	"bytes"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"path"
	"time"

	"folio/internal/sharing"
	"folio/internal/storage"
)

func shareError(w http.ResponseWriter, err error) {
	var p *sharing.Error
	if errors.As(err, &p) {
		if p.Status == 429 {
			w.Header().Set("Retry-After", "60")
		}
		writeError(w, p.Status, "share_error", p.Message, nil)
		return
	}
	var e *storage.Error
	if errors.As(err, &e) {
		storageError(w, err)
		return
	}
	log.Printf("分享操作失败：%v", err)
	writeError(w, 500, "share_error", "分享操作未完成，请刷新管理列表核对结果并重试；不要删除原文件", nil)
}
func shareCookie(r *http.Request, id string) string {
	c, e := r.Cookie("folio_share_access")
	if e != nil {
		return ""
	}
	return c.Value
}
func (a *api) shareWork(w http.ResponseWriter, r *http.Request) bool {
	if a.Shares.StartWork(r.Context()) {
		return true
	}
	w.Header().Set("Retry-After", "2")
	writeError(w, 429, "rate_limited", "分享读取或复制繁忙，请稍后重试", nil)
	return false
}
func (a *api) registerSharing(mux *http.ServeMux) {
	if a.Shares == nil {
		return
	}
	mux.HandleFunc("GET /api/v1/shares", a.protect(func(w http.ResponseWriter, r *http.Request) {
		p, _ := a.Auth.Authenticate(sessionToken(r))
		offset, limit, ok := pagination(w, r)
		if !ok {
			return
		}
		if r.URL.Query().Get("limit") == "" {
			limit = 20
		}
		if limit > 50 {
			writeError(w, 400, "invalid_request", "分享每页最多 50 条", nil)
			return
		}
		records, total, err := a.Shares.List(p.ID, offset, limit)
		if err != nil {
			shareError(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"entries": records, "total": total, "offset": offset, "limit": limit})
	}))
	mux.HandleFunc("POST /api/v1/shares/analyze", a.protect(func(w http.ResponseWriter, r *http.Request) {
		if !a.shareWork(w, r) {
			return
		}
		defer a.Shares.EndWork()
		var input struct {
			Root    string `json:"root"`
			Include bool   `json:"include"`
		}
		if !decodeJSON(w, r, 8192, &input) {
			return
		}
		scan, err := sharing.ScanFiles(a.Workspace, input.Root, input.Include)
		if err != nil {
			shareError(w, err)
			return
		}
		sharing.SortScan(&scan)
		writeJSON(w, 200, scan)
	}))
	save := a.protect(func(w http.ResponseWriter, r *http.Request) {
		if !a.shareWork(w, r) {
			return
		}
		defer a.Shares.EndWork()
		var input sharing.Input
		if !decodeJSON(w, r, 1<<20, &input) {
			return
		}
		p, _ := a.Auth.Authenticate(sessionToken(r))
		record, err := a.Shares.Save(p.ID, r.PathValue("id"), input)
		if err != nil {
			shareError(w, err)
			return
		}
		status := 200
		if r.PathValue("id") == "" {
			status = 201
		}
		writeJSON(w, status, record)
	})
	mux.HandleFunc("POST /api/v1/shares", save)
	mux.HandleFunc("PUT /api/v1/shares/{id}", save)
	mux.HandleFunc("DELETE /api/v1/shares/{id}", a.protect(func(w http.ResponseWriter, r *http.Request) {
		p, _ := a.Auth.Authenticate(sessionToken(r))
		if err := a.Shares.Delete(p.ID, r.PathValue("id")); err != nil {
			shareError(w, err)
			return
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
	}))
	// 转存必须同时持有分享访问资格与当前接收账号的 CSRF，不能由公开 GET 触发写入。
	mux.HandleFunc("POST /api/v1/shares/{id}/import", a.protect(func(w http.ResponseWriter, r *http.Request) {
		if !a.shareWork(w, r) {
			return
		}
		defer a.Shares.EndWork()
		var input struct {
			File      string `json:"file"`
			Directory string `json:"directory"`
		}
		if !decodeJSON(w, r, 16384, &input) {
			return
		}
		p, _ := a.Auth.Authenticate(sessionToken(r))
		result, err := a.Shares.ImportContext(r.Context(), r.PathValue("id"), shareCookie(r, r.PathValue("id")), input.File, p.ID, input.Directory)
		a.indexChange(r, err, result)
		if err != nil {
			shareError(w, err)
			return
		}
		writeJSON(w, 201, map[string]string{"path": result})
	}))
	if a.shareChallenges != nil {
		mux.HandleFunc("GET /api/v1/public/challenge", a.shareChallenges.issue)
	}
	mux.HandleFunc("GET /api/v1/public/shares/{id}", a.publicTraffic(func(w http.ResponseWriter, r *http.Request) {
		protected, err := a.Shares.Info(r.PathValue("id"))
		if err != nil {
			shareError(w, err)
			return
		}
		writeJSON(w, 200, struct {
			Protected bool `json:"protected"`
			Challenge bool `json:"challenge,omitempty"`
		}{Protected: protected, Challenge: a.shareChallenges != nil})
	}))
	mux.HandleFunc("POST /api/v1/public/shares/{id}/enter", a.publicTraffic(func(w http.ResponseWriter, r *http.Request) {
		if !a.allowedOrigin(r) {
			writeError(w, 403, "forbidden", "来源校验失败", nil)
			return
		}
		var input struct {
			Password string `json:"password"`
			ALTCHA   string `json:"altcha"`
		}
		limit := int64(1024)
		if a.shareChallenges != nil {
			limit = 4096
		}
		if !decodeJSON(w, r, limit, &input) {
			return
		}
		if a.shareChallenges != nil && !a.shareChallenges.verify(input.ALTCHA) {
			writeError(w, 403, "challenge_failed", "人机验证失败，请重试", nil)
			return
		}
		if len(input.Password) > 6 {
			writeError(w, 400, "invalid_request", "请输入六位数字密码", nil)
			return
		}
		id := r.PathValue("id")
		remote, _, err := net.SplitHostPort(r.RemoteAddr)
		if err != nil {
			remote = r.RemoteAddr
		}
		record, token, err := a.Shares.Enter(id, input.Password, shareCookie(r, id), remote)
		if err != nil {
			shareError(w, err)
			return
		}
		http.SetCookie(w, &http.Cookie{Name: "folio_share_access", Value: token, Path: "/api/v1", HttpOnly: true, Secure: a.SecureCookie, SameSite: http.SameSiteStrictMode, MaxAge: int(sharing.GrantLifetime.Seconds())})
		writeJSON(w, 200, record)
	}))
	mux.HandleFunc("GET /api/v1/public/shares/{id}/manifest", a.publicTraffic(func(w http.ResponseWriter, r *http.Request) {
		record, err := a.Shares.Manifest(r.PathValue("id"), shareCookie(r, r.PathValue("id")))
		if err != nil {
			shareError(w, err)
			return
		}
		writeJSON(w, 200, record)
	}))
	mux.HandleFunc("GET /api/v1/public/shares/{id}/files/{file}/{action}", a.publicTraffic(func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if r.PathValue("action") == "download" && r.Header.Get("X-Folio-Traffic-Check") == "1" {
			if _, err := a.Shares.Manifest(id, shareCookie(r, id)); err != nil {
				shareError(w, err)
				return
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if !a.shareWork(w, r) {
			return
		}
		defer a.Shares.EndWork()
		action := r.PathValue("action")
		file, record, err := a.Shares.OpenPublic(r.Context(), id, shareCookie(r, id), r.PathValue("file"), action)
		if err != nil {
			shareError(w, err)
			return
		}
		if file.Stream != nil {
			defer file.Stream.Close()
		}
		switch action {
		case "metadata":
			writeJSON(w, 200, file.Metadata)
		case "content":
			if file.Metadata.Viewer != "text" && file.Metadata.Viewer != "markdown" && file.Metadata.Viewer != "table" {
				writeError(w, 415, "unsupported_file_type", "此文件仅支持下载或附件预览", nil)
				return
			}
			if file.Stream != nil {
				body, e := file.Stream.Open(0, file.Metadata.Size)
				if e != nil {
					shareError(w, e)
					return
				}
				defer body.Close()
				var buf bytes.Buffer
				buf.Grow(int(file.Metadata.Size))
				n, e := io.Copy(struct{ io.Writer }{&buf}, io.LimitReader(body, file.Metadata.Size+1))
				if e != nil || n != file.Metadata.Size {
					shareError(w, &storage.Error{Code: "file_changed"})
					return
				}
				file.Data = buf.Bytes()
			}
			rendered := ""
			if file.Metadata.Viewer == "markdown" {
				rendered, err = sharing.Render(file.Path, file.Data, id, record.Files)
				if err != nil {
					shareError(w, err)
					return
				}
			}
			writeJSON(w, 200, map[string]any{"metadata": file.Metadata, "content": string(file.Data), "html": rendered})
		case "preview", "download":
			preview := action == "preview"
			if preview && file.Metadata.Viewer != "image" && file.Metadata.Viewer != "pdf" {
				writeError(w, 415, "preview_unavailable", "此文件不支持安全预览", nil)
				return
			}
			setFileHeaders(w, preview, file.Metadata)
			if file.Stream != nil {
				serveTransfer(w, r, file.Stream, time.Time{})
				return
			}
			http.ServeContent(w, r, path.Base(file.Path), time.Time{}, bytes.NewReader(file.Data))
		default:
			writeError(w, 404, "not_found", "分享操作不存在", nil)
		}
	}))
}

func (a *api) publicTraffic(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if meter := a.trafficMeter(); meter != nil {
			id, quota, err := a.Shares.TrafficOwner(r.PathValue("id"))
			if err != nil {
				shareError(w, err)
				return
			}
			release, ok := a.System.guardAccount(w, id)
			if !ok {
				return
			}
			defer release()
			attributeTraffic(r, id, trafficShares)
			if !meter.allow(w, id, quota, true) {
				return
			}
		}
		next(w, r)
	}
}
