package httpapi

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"folio/internal/auth"
	"folio/internal/search"
	"folio/internal/sharing"
	"folio/internal/storage"
)

type Options struct {
	Events         *changeHub
	Shares         *sharing.Service
	System         *Accounts
	OwnerID        int64
	WorkspaceFor   func(int64) (string, error)
	UserUsage      func(int64) (storage.Usage, error)
	WorkspaceID    string
	Search         *search.Index
	Auth           *auth.Service
	Workspace      storage.Workspace
	SecureCookie   bool
	Origin         string
	RateLimitBytes int64
	MCPDownloads   *mcpDownloads

	shareChallenges *shareChallenges
}
type api struct {
	Options
	mcpReads  *mcpReadCoverage
	linkPlans moveLinkPlans
}

const cookieName = "folio_session"

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}
func writeError(w http.ResponseWriter, status int, code, message string, details any) {
	writeJSON(w, status, map[string]any{"error": map[string]any{"code": code, "message": message, "details": details}})
}
func storageError(w http.ResponseWriter, err error) {
	status, code, message, details := storageFailure(err)
	writeError(w, status, code, message, details)
}

func storageFailure(err error) (int, string, string, any) {
	var problem *storage.Error
	if !errors.As(err, &problem) {
		log.Printf("文件操作失败：%v", err)
		return 500, "internal_error", "文件操作失败，草稿已保留，请检查服务日志和磁盘状态", nil
	}
	statuses := map[string]int{"storage_unavailable": 503, "permission_denied": 403, "already_restored": 409, "not_a_directory": 400, "trash_not_found": 404, "invalid_line_range": 400, "invalid_patch": 400, "patch_mismatch": 409, "patch_too_large": 413, "quota_exceeded": 413, "path_invalid": 400, "not_found": 404, "target_exists": 409, "forbidden": 403, "unsupported_file_type": 415, "too_large": 413, "revision_conflict": 412, "precondition_required": 428, "file_changed": 409, "durability_uncertain": 500, "preview_unavailable": 415, "operation_in_progress": 409, "trash_unavailable": 503, "trash_damaged": 422, "trash_failed": 500, "trash_incomplete": 500}
	messages := map[string]string{"storage_unavailable": "工作区存储暂不可用，请检查连接后重试；原件和草稿仍保留", "permission_denied": "存储服务拒绝访问，请检查工作区存储凭据及权限", "already_restored": "此回收记录已恢复，请刷新回收站并核对原路径", "not_a_directory": "路径指向文件，请选择目录", "trash_not_found": "回收记录不存在，可能已恢复或已清理，请刷新回收站", "invalid_line_range": "行读取范围不正确：起始行从 1 开始，行数须为 1–1000", "invalid_patch": "补丁格式、行数、顺序或文件头不正确，请核对单文件 unified diff", "patch_mismatch": "补丁的行号、上下文、删除内容或末尾换行与原文不匹配；未保存任何补丁内容", "patch_too_large": "补丁超过 1 MiB、20000 操作行、256 个块，或源/结果超过 200000 行", "quota_exceeded": "工作区配额不足，请清理回收站或联系管理员调整配额；草稿和待上传原件仍保留", "operation_in_progress": "文件正在上传，或目录包含未完成的临时/不支持条目，请稍后检查再操作", "trash_unavailable": "回收站尚未配置", "trash_damaged": "恢复记录或副本损坏，请保留记录并检查应用数据目录", "trash_failed": "操作未完成，原文件或恢复副本仍保留，请检查后重试", "trash_incomplete": "回收站操作未完成，恢复记录与隔离原件已保留，请打开回收站恢复或联系管理员检查", "path_invalid": "路径不安全或不受支持", "not_found": "文件或目录不存在", "target_exists": "同名文件或目录已存在", "forbidden": "没有操作权限", "unsupported_file_type": "仅支持普通 UTF-8 文本，拒绝特殊文件及硬链接", "too_large": "文件超过此类型的大小限制", "revision_conflict": "文件已被其他编辑器修改，请比较两个版本", "preview_unavailable": "此文件不支持安全预览或超过预览限制，请下载查看", "precondition_required": "保存必须携带读取时的版本", "file_changed": "读取或操作期间文件发生变化，请重试", "durability_uncertain": "操作可能已应用，但持久化结果未确认；请保留草稿并刷新文件列表/回收站核对，勿盲目覆盖重试"}
	status := statuses[problem.Code]
	switch problem.Code {
	case "history_unavailable":
		status = 503
		messages[problem.Code] = "版本历史暂不可用；未覆盖原文件，请检查存储后重试"
	case "history_not_found":
		status = 404
		messages[problem.Code] = "历史版本不存在，可能已清理，请刷新历史列表"
	case "history_damaged":
		status = 422
		messages[problem.Code] = "历史快照缺失或损坏，未覆盖原文件，请检查工作区存储"
	}
	if status == 0 {
		status = 500
	}
	if status >= 500 {
		log.Printf("文件操作未完成：%v", err)
	}
	details := make(map[string]any, len(problem.Details)+1)
	for key, value := range problem.Details {
		details[key] = value
	}
	if problem.Revision != "" {
		details["currentRevision"] = problem.Revision
	}
	message := messages[problem.Code]
	if problem.Code == "not_found" && details["reason"] == "parent_not_found" {
		message = "父目录不存在，请先逐级创建目录；本次未自动创建"
	}
	if problem.Code == "invalid_patch" && details["reason"] == "invalid_line_prefix" {
		message = "补丁行前缀无效：上下文行须以一个空格开头，新增行以 + 开头，删除行以 - 开头；空白上下文行也须保留空格"
	}
	return status, problem.Code, message, details
}
func decodeJSON(w http.ResponseWriter, r *http.Request, limit int64, target any) bool {
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" {
		writeError(w, 415, "unsupported_media_type", "请使用 application/json", nil)
		return false
	}
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	err = decoder.Decode(target)
	if err == nil {
		var extra any
		if next := decoder.Decode(&extra); next != io.EOF {
			if next == nil {
				err = errors.New("多个 JSON 值")
			} else {
				err = next
			}
		}
	}
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, 413, "too_large", "请求体过大", nil)
		} else {
			writeError(w, 400, "invalid_request", "JSON 请求格式不正确", nil)
		}
		return false
	}
	return true
}
func sessionToken(r *http.Request) string {
	cookie, err := r.Cookie(cookieName)
	if err != nil {
		return ""
	}
	return cookie.Value
}
func (a *api) cookie(w http.ResponseWriter, value string, clear bool) {
	c := &http.Cookie{Name: cookieName, Value: value, Path: "/api/v1", HttpOnly: true, Secure: a.SecureCookie, SameSite: http.SameSiteStrictMode, MaxAge: int(auth.SessionLifetime.Seconds())}
	if clear {
		c.MaxAge = -1
		c.Expires = time.Unix(1, 0)
	}
	http.SetCookie(w, c)
}
func (a *api) allowedOrigin(r *http.Request) bool {
	if r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		return false
	}
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	expected := a.Origin
	if expected == "" {
		scheme := "https"
		if !a.SecureCookie {
			scheme = "http"
		}
		expected = scheme + "://" + r.Host
	}
	return origin == expected
}
func (a *api) protect(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if a.Auth == nil {
			writeError(w, 401, "unauthenticated", "请先登录", nil)
			return
		}
		principal, access, err := authenticateRequest(a.Auth, r)
		if err != nil {
			if !errors.Is(err, auth.ErrCredentials) {
				writeError(w, 500, "internal_error", "认证服务暂时不可用，请保留当前草稿并稍后重试", nil)
				return
			}
			if _, bearer := r.Header["Authorization"]; bearer || r.URL.Path == "/api/v1/application" {
				w.Header().Set("WWW-Authenticate", `Bearer realm="folio", error="invalid_token"`)
				writeError(w, 401, "unauthenticated", "访问令牌无效、已过期或已撤销", nil)
			} else if _, cookieErr := r.Cookie(cookieName); errors.Is(cookieErr, http.ErrNoCookie) {
				w.Header().Set("WWW-Authenticate", `Bearer realm="folio"`)
				writeError(w, 401, "unauthenticated", "缺少访问令牌或登录会话，请提供 Bearer 访问令牌或先登录", nil)
			} else {
				writeError(w, 401, "unauthenticated", "登录已过期，请重新登录；未保存草稿会保留在当前页面", nil)
			}
			return
		}
		category, limited := privateTrafficCategory(r.Pattern)
		if transfer, ok := r.Context().Value(trafficRequestKey{}).(*trafficRequest); ok {
			transfer.quota = principal.TrafficQuota
			if access != nil && r.Pattern != "GET /api/v1/workspace/archive" {
				category = trafficAPI
			}
			transfer.accountID, transfer.category = principal.ID, category
		}
		if a.OwnerID != 0 && principal.ID != a.OwnerID {
			writeError(w, 409, "workspace_changed", "账户工作区已切换，请重新加载", nil)
			return
		}
		if access != nil {
			if !authorizeToken(access, r) {
				writeError(w, 403, "token_forbidden", "访问令牌没有此接口的权限", nil)
				return
			}
			if access.WorkspaceID != a.WorkspaceID {
				writeError(w, 409, "workspace_changed", "令牌绑定的工作区已变化，请在用户设置中重新生成令牌", nil)
				return
			}
			if err := a.Auth.TouchAccessToken(access.ID); err != nil {
				writeError(w, 500, "internal_error", "令牌使用记录保存失败，请稍后重试", nil)
				return
			}
		}
		if access == nil && r.Method != http.MethodGet && r.Method != http.MethodHead {
			if !a.allowedOrigin(r) || subtle.ConstantTimeCompare([]byte(r.Header.Get("X-CSRF-Token")), []byte(principal.CSRF)) != 1 {
				writeError(w, 403, "forbidden", "来源或 CSRF 校验失败", nil)
				return
			}
		}
		if !strings.HasPrefix(r.URL.Path, "/api/v1/auth/") {
			expected := r.Header.Get("X-Folio-Workspace")
			if expected == "" {
				expected = r.URL.Query().Get("workspace")
			}
			if expected != "" && expected != a.WorkspaceID {
				writeError(w, 409, "workspace_changed", "服务工作区已切换，请保留当前草稿后重新加载页面", nil)
				return
			}
		}
		if access != nil {
			r = withChangeSource(r, access.Name)
		}
		if limited && !a.trafficMeter().allow(w, principal.ID, principal.TrafficQuota, false) {
			return
		}
		if !validateQueryPath(w, r) {
			return
		}
		next(w, r)
	}
}
func (a *api) register(mux *http.ServeMux) {
	a.registerData(mux)
	a.registerMCP(mux)
	a.registerEvents(mux)
	a.registerPatch(mux)
	a.registerApplication(mux)
	a.registerTokens(mux)
	a.registerSharing(mux)
	a.registerUsers(mux)
	a.registerSystem(mux)
	a.registerAttachments(mux)
	a.registerEntries(mux)
	a.registerSearch(mux)
	a.registerLinks(mux)
	a.registerHistory(mux)
	mux.HandleFunc("POST /api/v1/auth/login", func(w http.ResponseWriter, r *http.Request) {
		if a.Auth == nil {
			writeError(w, 503, "unavailable", "认证服务不可用", nil)
			return
		}
		if !a.allowedOrigin(r) {
			writeError(w, 403, "forbidden", "来源校验失败", nil)
			return
		}
		var body struct {
			Username string `json:"username"`
			Password string `json:"password"`
		}
		if !decodeJSON(w, r, 4096, &body) {
			return
		}
		if len(body.Username) > 128 || len(body.Password) > 1024 {
			writeError(w, 400, "invalid_request", "账号或密码过长", nil)
			return
		}
		remote, _, err := net.SplitHostPort(r.RemoteAddr)
		if err != nil {
			remote = r.RemoteAddr
		}
		token, principal, err := a.Auth.Login(body.Username, body.Password, sessionToken(r), remote)
		if errors.Is(err, auth.ErrLoginBusy) {
			w.Header().Set("Retry-After", "1")
			writeError(w, 429, "rate_limited", err.Error(), nil)
			return
		}
		if errors.Is(err, auth.ErrCredentials) {
			writeError(w, 401, "unauthenticated", err.Error(), nil)
			return
		}
		if errors.Is(err, auth.ErrRateLimited) {
			w.Header().Set("Retry-After", "600")
			writeError(w, 429, "rate_limited", err.Error(), nil)
			return
		}
		if err != nil {
			writeError(w, 500, "internal_error", "登录失败，请稍后重试", nil)
			return
		}
		workspaceID, err := a.workspaceFor(principal.ID)
		if err != nil {
			_ = a.Auth.Logout(token)
			writeError(w, 500, "workspace_unavailable", "工作区打开失败，请重试或联系管理员", nil)
			return
		}
		a.cookie(w, token, false)
		writeJSON(w, 200, struct {
			*auth.Principal
			WorkspaceID string `json:"workspaceId"`
		}{principal, workspaceID})
	})
	mux.HandleFunc("GET /api/v1/auth/me", a.protect(func(w http.ResponseWriter, r *http.Request) {
		principal, err := a.Auth.Authenticate(sessionToken(r))
		if err != nil {
			writeError(w, 401, "unauthenticated", "请重新登录", nil)
			return
		}
		workspaceID, err := a.workspaceFor(principal.ID)
		if err != nil {
			writeError(w, 500, "workspace_unavailable", "工作区打开失败，请重试或联系管理员", nil)
			return
		}
		writeJSON(w, 200, struct {
			*auth.Principal
			WorkspaceID string `json:"workspaceId"`
		}{principal, workspaceID})
	}))
	mux.HandleFunc("POST /api/v1/auth/logout", a.protect(func(w http.ResponseWriter, r *http.Request) {
		if err := a.Auth.Logout(sessionToken(r)); err != nil {
			writeError(w, 500, "internal_error", "退出失败，请重试", nil)
			return
		}
		a.cookie(w, "", true)
		writeJSON(w, 200, map[string]bool{"ok": true})
	}))
	mux.HandleFunc("GET /api/v1/workspace/tree", a.protect(a.list))
	mux.HandleFunc("GET /api/v1/files/content", a.protect(a.readContent))
	mux.HandleFunc("GET /api/v1/files/revision", a.protect(func(w http.ResponseWriter, r *http.Request) {
		// 仅检查有编辑上限的普通文本；不递归散列被外部替换成目录的路径。
		content, err := a.Workspace.Read(r.URL.Query().Get("path"))
		if err != nil {
			storageError(w, err)
			return
		}
		w.Header().Set("ETag", `"`+content.Revision+`"`)
		writeJSON(w, 200, map[string]string{"path": content.Path, "revision": content.Revision})
	}))
	mux.HandleFunc("PUT /api/v1/files/content", a.protect(func(w http.ResponseWriter, r *http.Request) { a.write(w, r, false) }))
	mux.HandleFunc("POST /api/v1/files", a.protect(func(w http.ResponseWriter, r *http.Request) { a.write(w, r, true) }))
	mux.HandleFunc("POST /api/v1/directories", a.protect(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Path *string `json:"path"`
		}
		if !decodeJSON(w, r, 8192, &body) {
			return
		}
		name := ""
		if body.Path != nil {
			name = *body.Path
		}
		if !validatePathParameter(w, name, body.Path != nil, "body") {
			return
		}
		err := a.Workspace.Mkdir(name)
		a.indexChange(r, err, name)
		if err != nil {
			storageError(w, err)
			return
		}
		writeJSON(w, 201, map[string]string{"path": name})
	}))
}
func (a *api) list(w http.ResponseWriter, r *http.Request) {
	offset, limit := 0, 200
	if r.URL.Query().Get("offset") != "" {
		if _, err := parseInt(r.URL.Query().Get("offset"), &offset); err != nil || offset < 0 {
			writeError(w, 400, "invalid_request", "分页参数不正确", nil)
			return
		}
	}
	if r.URL.Query().Get("limit") != "" {
		if _, err := parseInt(r.URL.Query().Get("limit"), &limit); err != nil || limit < 1 || limit > 1000 {
			writeError(w, 400, "invalid_request", "每页条数须为 1 到 1000", nil)
			return
		}
	}
	entries, total, err := a.Workspace.List(r.URL.Query().Get("path"), offset, limit)
	if err != nil {
		storageError(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"entries": entries, "total": total, "offset": offset, "limit": limit})
}
func (a *api) write(w http.ResponseWriter, r *http.Request, create bool) {
	var body struct {
		Path     *string `json:"path,omitempty"`
		Content  *string `json:"content"`
		Encoding string  `json:"encoding"`
	}
	// JSON 对控制字符的转义最多放大六倍，真正的正文限制仍由存储层执行。
	if !decodeJSON(w, r, a.Workspace.Limits().Text*6+16384, &body) {
		return
	}
	name := r.URL.Query().Get("path")
	if create {
		name = ""
		if body.Path != nil {
			name = *body.Path
		}
		if !validatePathParameter(w, name, body.Path != nil, "body") {
			return
		}
	}
	if body.Content == nil {
		writeError(w, 400, "invalid_request", "必须提供字符串 content；创建或保存空文件请显式传入空字符串", nil)
		return
	}
	if body.Encoding != "" && body.Encoding != "utf-8" {
		writeError(w, 422, "invalid_encoding", "仅支持 UTF-8", nil)
		return
	}
	revision := r.Header.Get("If-Match")
	if !create {
		if revision == "" {
			storageError(w, &storage.Error{Code: "precondition_required"})
			return
		}
		if !strings.HasPrefix(revision, `"sha256:`) || !strings.HasSuffix(revision, `"`) || strings.Contains(revision, ",") {
			writeError(w, 400, "invalid_request", "If-Match 必须为读取时返回的单个强 ETag", nil)
			return
		}
		revision = strings.Trim(revision, `"`)
	}
	newRevision, err := a.Workspace.Write(name, *body.Content, revision, create, saveSource(r))
	a.indexChange(r, err, name)
	if err != nil {
		storageError(w, err)
		return
	}
	status := 200
	if create {
		status = 201
	}
	w.Header().Set("ETag", `"`+newRevision+`"`)
	writeJSON(w, status, map[string]string{"path": name, "revision": newRevision, "savedAt": time.Now().UTC().Format(time.RFC3339Nano)})
}

func parseInt(raw string, out *int) (int, error) {
	value, err := strconv.Atoi(raw)
	*out = value
	return value, err
}

// 文件系统报错可能发生在发布后；已知路径仍核对，不确定恢复路径时全量补偿。
func (a *api) indexChange(r *http.Request, err error, paths ...string) {
	if err != nil {
		var problem *storage.Error
		if errors.As(err, &problem) && problem.Code != "durability_uncertain" && problem.Code != "trash_failed" && problem.Code != "trash_incomplete" {
			return
		}
	}
	if a.Events != nil {
		var source *changeSource
		if err == nil && r != nil {
			source = requestSource(r)
		}
		a.Events.publish(source, paths...)
	}
	if a.Search == nil {
		return
	}
	if len(paths) == 0 {
		a.Search.Refresh(false)
	} else {
		a.Search.Changed(paths...)
	}
}

func (a *api) workspaceFor(id int64) (string, error) {
	if a.WorkspaceFor != nil {
		return a.WorkspaceFor(id)
	}
	return a.WorkspaceID, nil
}
