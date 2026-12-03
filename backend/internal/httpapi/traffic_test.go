package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"mime/multipart"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"folio/internal/auth"
	"folio/internal/config"
	"folio/internal/sharing"
	"folio/internal/storage"
)

func TestTrafficResetRemaining(t *testing.T) {
	for duration, want := range map[time.Duration]string{
		0: "1min", time.Nanosecond: "1min", 7*time.Minute + time.Second: "8min", 59 * time.Minute: "59min", 59*time.Minute + time.Second: "1h",
		3*time.Hour + 11*time.Minute + time.Second: "3h12min", 24*time.Hour - time.Second: "1天", 24*time.Hour + 59*time.Minute: "1天", 53*time.Hour + 21*time.Minute: "2天5h",
	} {
		if got := trafficResetRemaining(duration); got != want {
			t.Errorf("%v: %s，期望 %s", duration, got, want)
		}
	}
}

func TestTrafficWeekAndPersistence(t *testing.T) {
	accounts, err := auth.Open(t.TempDir(), "traffic-password")
	if err != nil {
		t.Fatal(err)
	}
	defer accounts.Close()
	for _, schedule := range []config.TrafficReset{{}, {DaysFromMonday: 6, Hour: 23, Minute: 30}} {
		t.Run(fmt.Sprint(schedule), func(t *testing.T) {
			if _, err := accounts.Database().Exec(`DELETE FROM traffic_usage`); err != nil {
				t.Fatal(err)
			}
			boundary := time.Date(2026, 11, 30-schedule.DaysFromMonday/6, schedule.Hour, schedule.Minute, 0, 0, time.UTC)
			now := boundary.Add(-time.Minute)
			m := newTrafficMeter(accounts.Database(), func() time.Time { return now }, schedule)
			read := func(want int64, reset time.Time) {
				t.Helper()
				usage, err := m.usage(1, 5, now)
				if err != nil || usage.Used != want || usage.Quota != 5 || usage.ResetAt != reset || len(usage.Categories) != 5 {
					t.Fatal(usage, err)
				}
			}
			m.add(1, trafficNotes, 2)
			if err := m.flush(); err != nil {
				t.Fatal(err)
			}
			m.add(1, trafficNotes, 3)
			read(5, boundary)
			if err := m.flush(); err != nil {
				t.Fatal(err)
			}
			if err := m.flush(); err != nil {
				t.Fatal(err)
			}
			read(5, boundary)
			now = boundary
			read(0, boundary.AddDate(0, 0, 7))
			for weeks := 0; weeks <= 8; weeks++ {
				now = boundary.AddDate(0, 0, -7*weeks)
				m.add(1, trafficNotes, 1)
				if err := m.flush(); err != nil {
					t.Fatal(err)
				}
			}
			now = boundary
			m.add(1, trafficNotes, 1)
			if err := m.flush(); err != nil {
				t.Fatal(err)
			}
			var count int
			var oldest string
			if err := accounts.Database().QueryRow(`SELECT count(*), min(week) FROM traffic_usage`).Scan(&count, &oldest); err != nil || count != 8 || oldest != boundary.AddDate(0, 0, -49).Format(trafficWeek) {
				t.Fatal(count, oldest, err)
			}
		})
	}
}

func TestTrafficAccountingLimitsAndAdminReset(t *testing.T) {
	base := t.TempDir()
	workspace, data := filepath.Join(base, "workspace"), filepath.Join(base, "data")
	for _, dir := range []string{workspace, data} {
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	accounts, err := auth.Open(data, "admin-traffic-password")
	if err != nil {
		t.Fatal(err)
	}
	defer accounts.Close()
	now := time.Date(2026, 11, 29, 23, 52, 1, 0, time.UTC)
	handler, err := newAccounts(fstest.MapFS{"index.html": {Data: []byte("Folio")}}, config.Config{Workspace: workspace, AppData: data, Limits: storage.DefaultLimits, IndexLimit: 1 << 20, ShareChallenge: true, RateLimitBytes: 1 << 20}, accounts, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	defer handler.Close()
	app := &demoTestApp{t: t, handler: handler}
	admin := app.login("admin", "admin-traffic-password")
	input := auth.UserInput{Username: "traffic", Enabled: true, Quota: auth.DefaultQuota, Password: "another-traffic-password"}
	u, err := accounts.SaveUser(0, input)
	if err != nil {
		t.Fatal(err)
	}
	user := app.login(input.Username, input.Password)
	entry, err := handler.get(user.ID)
	if err != nil {
		t.Fatal(err)
	}

	call := func(s demoTestSession, method, path string, raw io.Reader, headers map[string]string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, raw)
		if s.cookie != nil {
			r.AddCookie(s.cookie)
			r.Header.Set("X-CSRF-Token", s.CSRF)
		}
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	usage := func(id int64) trafficUsage {
		t.Helper()
		result, err := handler.traffic.usage(id, 0, now)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	assert := func(id int64, category trafficCategory, bytes int64) {
		t.Helper()
		if got := usage(id).Categories[category]; got != bytes {
			t.Fatalf("账号 %d %s：%d，期望 %d", id, category, got, bytes)
		}
	}
	if usage(user.ID).Used != 0 {
		t.Fatal("登录计费")
	}
	for _, path := range []string{"/", "/api/v1/auth/me", "/api/v1/public/challenge", "/api/v1/openapi.json", "/api/v1/healthz"} {
		demoTestStatus(t, call(user, "GET", path, nil, nil), 200, "")
	}
	// SSE 在已取消的请求上立即退出；写出的首个事件仍不计费。
	r := httptest.NewRequest("GET", "/api/v1/workspace/events?workspace="+entry.id, nil)
	r.AddCookie(user.cookie)
	ctx, cancel := context.WithCancel(r.Context())
	cancel()
	handler.ServeHTTP(httptest.NewRecorder(), r.WithContext(ctx))
	demoTestStatus(t, call(demoTestSession{}, "GET", "/api/v1/workspace/tree", nil, nil), 401, "unauthenticated")
	if u := usage(user.ID); u.Used != 0 {
		t.Fatal("排除项计费", u)
	}

	jsonHeader := map[string]string{"Content-Type": "application/json"}
	file := `{"path":"note.md","content":"# 测试"}`
	create := call(user, "POST", "/api/v1/files", strings.NewReader(file), jsonHeader)
	demoTestStatus(t, create, 201, "")
	assert(user.ID, trafficNotes, int64(len(file)+create.Body.Len()))
	var saved struct{ Revision string }
	if err := json.Unmarshal(create.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	share := app.call(user, "POST", "/shares", sharing.Input{Root: "note.md", Title: "测试", Mode: "snapshot", Files: []storage.BundleFile{{Path: "note.md", Revision: saved.Revision}}})
	demoTestStatus(t, share, 201, "")
	var record sharing.Record
	if err := json.Unmarshal(share.Body.Bytes(), &record); err != nil {
		t.Fatal(err)
	}
	visitor := "/api/v1/public/shares/" + record.ID
	info := call(admin, "GET", visitor, nil, nil)
	demoTestStatus(t, info, 200, "")
	assert(user.ID, trafficShares, int64(info.Body.Len()))
	assert(admin.ID, trafficShares, 0)
	unknown := call(user, "GET", "/api/v1/public/shares/0000000000000000", nil, nil)
	demoTestStatus(t, unknown, 404, "share_error")
	assert(user.ID, trafficShares, int64(info.Body.Len()))

	_, token, err := accounts.CreateAccessToken(user.ID, entry.id, "流量测试", 0, auth.TokenPermissions{Files: "write", Search: "none", Trash: "none"})
	if err != nil {
		t.Fatal(err)
	}
	bearer := map[string]string{"Authorization": "Bearer " + token}
	downloadPath := "/api/v1/files/download?path=note.md"
	webDownload := call(user, "GET", downloadPath, nil, nil)
	demoTestStatus(t, webDownload, 200, "")
	demoTestStatus(t, call(user, "HEAD", downloadPath, nil, nil), 200, "")
	assert(user.ID, trafficAttachments, int64(webDownload.Body.Len()))
	apiDownload := call(admin, "GET", downloadPath, nil, bearer)
	demoTestStatus(t, apiDownload, 200, "")
	assert(user.ID, trafficAPI, int64(apiDownload.Body.Len()))
	assert(admin.ID, trafficAPI, 0)
	mcp := func(name string, args string) (*httptest.ResponseRecorder, int64) {
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":%q,"arguments":%s}}`, name, args)
		response := call(user, "POST", "/mcp", strings.NewReader(body), map[string]string{"Authorization": bearer["Authorization"], "Content-Type": "application/json", "Accept": "application/json, text/event-stream"})
		return response, int64(len(body) + response.Body.Len())
	}
	read, mcpBytes := mcp("readContent", `{"path":"note.md"}`)
	demoTestStatus(t, read, 200, "")
	assert(user.ID, trafficAPI, int64(apiDownload.Body.Len())+mcpBytes)
	// 用实际成功的安全预览响应测试导出字节归类。
	var pngBytes bytes.Buffer
	if err := png.Encode(&pngBytes, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	if _, err := entry.store.Upload("", "inline.png", bytes.NewReader(pngBytes.Bytes()), true); err != nil {
		t.Fatal(err)
	}
	export := call(user, "GET", "/api/v1/exports/image?path=inline.png", nil, nil)
	demoTestStatus(t, export, 200, "")
	assert(user.ID, trafficExports, int64(pngBytes.Len()))

	if err := handler.traffic.flush(); err != nil {
		t.Fatal(err)
	}
	input.Password, input.TrafficQuota = "", usage(user.ID).Used
	userPath := fmt.Sprintf("/admin/users/%d", u.ID)
	demoTestStatus(t, app.call(admin, "PATCH", userPath, input), 200, "")
	var multipartBody bytes.Buffer
	mw := multipart.NewWriter(&multipartBody)
	part, err := mw.CreateFormFile("file", "blob.bin")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = part.Write([]byte{0, 1, 2})
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}
	upload := func() *httptest.ResponseRecorder {
		return call(user, "POST", "/api/v1/uploads", bytes.NewReader(multipartBody.Bytes()), map[string]string{"Content-Type": mw.FormDataContentType()})
	}
	before := usage(user.ID).Categories[trafficAttachments]
	rejected := upload()
	demoTestStatus(t, rejected, 429, "traffic_exceeded")
	assert(user.ID, trafficAttachments, before+int64(rejected.Body.Len())) // 拒绝时未读取 multipart。
	if !strings.Contains(rejected.Body.String(), "流量耗尽，于 8min 后重置") {
		t.Fatal(rejected.Body.String())
	}
	for _, path := range []string{visitor, visitor + "/manifest", visitor + "/files/abc/download"} {
		w := call(admin, "GET", path, nil, nil)
		demoTestStatus(t, w, 429, "traffic_exceeded")
		if !strings.Contains(w.Body.String(), "分享暂时不可用") || w.Header().Get("Retry-After") != "" {
			t.Fatal(w.Body.String(), w.Header())
		}
	}
	demoTestStatus(t, call(admin, "POST", visitor+"/enter", strings.NewReader(`{}`), jsonHeader), 429, "traffic_exceeded")
	demoTestStatus(t, app.call(user, "POST", "/shares", nil), 429, "traffic_exceeded")
	demoTestStatus(t, app.call(user, "PUT", "/shares/"+record.ID, nil), 429, "traffic_exceeded")
	demoTestStatus(t, call(user, "GET", "/api/v1/exports", nil, nil), 429, "traffic_exceeded")
	demoTestStatus(t, call(admin, "GET", downloadPath, nil, bearer), 429, "traffic_exceeded")
	down, _ := mcp("downloadFile", `{"path":"note.md"}`)
	demoTestStatus(t, down, 429, "traffic_exceeded")
	read, _ = mcp("readContent", `{"path":"note.md"}`)
	demoTestStatus(t, read, 200, "")
	demoTestStatus(t, call(user, "PUT", "/api/v1/files/content?path=note.md", strings.NewReader(`{"content":"仍能保存"}`), map[string]string{"Content-Type": "application/json", "If-Match": `"` + saved.Revision + `"`}), 200, "")
	demoTestStatus(t, app.call(user, "GET", "/files/history?path=note.md", nil), 200, "")
	demoTestStatus(t, app.call(user, "POST", userPath+"/traffic/reset", nil), 403, "forbidden")
	demoTestStatus(t, call(admin, "POST", "/api/v1"+userPath+"/traffic/reset", nil, map[string]string{"X-CSRF-Token": "invalid"}), 403, "forbidden")
	demoTestStatus(t, call(admin, "POST", "/api/v1"+userPath+"/traffic/reset", nil, nil), 204, "")
	if got := usage(user.ID).Used; got != 0 {
		t.Fatal("重置未清除库内和内存用量", got)
	}
	result := call(user, "GET", "/api/v1/workspace/usage", nil, nil)
	var current struct{ Traffic trafficUsage }
	if err := json.Unmarshal(result.Body.Bytes(), &current); err != nil || current.Traffic.Used != 0 || current.Traffic.Quota != input.TrafficQuota || len(current.Traffic.Categories) != 5 {
		t.Fatal(result.Body.String(), err)
	}
	demoTestStatus(t, upload(), 201, "")
	input.TrafficQuota = 0
	demoTestStatus(t, app.call(admin, "PATCH", userPath, input), 200, "")
	demoTestStatus(t, call(user, "GET", downloadPath, nil, nil), 200, "")
	used := usage(user.ID).Used
	demoTestStatus(t, call(user, "POST", "/api/v1/auth/logout", nil, nil), 200, "")
	if usage(user.ID).Used != used {
		t.Fatal("登出计费")
	}
	if err := handler.Close(); err != nil {
		t.Fatal(err)
	}
	var persisted int64
	if err := accounts.Database().QueryRow(`SELECT SUM(bytes) FROM traffic_usage WHERE account_id=?`, user.ID).Scan(&persisted); err != nil || persisted != used {
		t.Fatal(persisted, used, err)
	}
}
