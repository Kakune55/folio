package httpapi

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"folio/internal/auth"
	"folio/internal/s3test"
	"folio/internal/sharing"
	"folio/internal/storage"
)

func TestWorkspaceArchiveAndErase(t *testing.T) {
	for _, backend := range []string{"local", "s3"} {
		t.Run(backend, func(t *testing.T) { testWorkspaceArchiveAndErase(t, backend) })
	}
}

func testWorkspaceArchiveAndErase(t *testing.T, backend string) {
	app := newDemoTestApp(t, false)
	if backend == "s3" {
		remote := httptest.NewServer(&s3test.Server{Objects: map[string]s3test.Object{}})
		defer remote.Close()
		app.cfg.StorageBackend = backend
		app.cfg.S3 = storage.S3Options{AccessKey: "test-key", SecretKey: "test-secret", Bucket: "bucket", Endpoint: remote.URL, Prefix: "folio", PathStyle: true}
	}
	start := time.Date(2026, 12, 3, 0, 0, 0, 0, time.UTC)
	var elapsed atomic.Int64
	now := func() time.Time { return start.Add(time.Duration(elapsed.Load())) }
	var err error
	app.handler, err = newAccounts(fstest.MapFS{}, app.cfg, app.accounts, now)
	if err != nil {
		t.Fatal(err)
	}
	admin := app.login("admin", demoTestAdminPassword)
	if !admin.Admin {
		t.Fatal("应为管理员")
	}
	entry, err := app.handler.get(admin.ID)
	if err != nil {
		t.Fatal(err)
	}
	owner := entry.store
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	input := auth.UserInput{Username: "other", Enabled: true, Quota: auth.DefaultQuota, Password: "another-password"}
	other, err := app.accounts.SaveUser(0, input)
	check(err)
	otherEntry, err := app.handler.get(other.ID)
	check(err)
	_, err = otherEntry.store.Write("other.md", "other account", "", true)
	check(err)
	check(owner.Mkdir("目录"))
	check(owner.Mkdir("目录/空"))
	old, err := owner.Write("目录/笔记.md", "old contents", "", true)
	check(err)
	content := "# uniqueword\r\n原始\r\n"
	rev, err := owner.Write("目录/笔记.md", content, old, false)
	check(err)
	_, count, err := owner.HistoryList("目录/笔记.md", 0, 10)
	check(err)
	if count != 1 {
		t.Fatalf("没有历史版本：%d", count)
	}
	_, err = owner.Write("trashed.md", "trash", "", true)
	check(err)
	trashRev, err := owner.EntryRevision("trashed.md")
	check(err)
	_, err = owner.Trash("trashed.md", trashRev.Revision)
	check(err)
	share, err := app.handler.shares.Save(admin.ID, "", sharing.Input{Title: "快照", Mode: "snapshot", Root: "目录/笔记.md", Files: []storage.BundleFile{{Path: "目录/笔记.md", Revision: rev}}})
	check(err)
	_, _, err = app.handler.shares.Enter(share.ID, "", "", "test")
	check(err)
	if backend == "local" {
		target := filepath.Join(app.cfg.Workspace, fmt.Sprint(admin.ID), "目录")
		outside := filepath.Join(t.TempDir(), "outside.md")
		check(os.WriteFile(outside, []byte("不应读取或删除"), 0600))
		if err := os.Symlink(outside, filepath.Join(target, "symlink.md")); err != nil {
			t.Logf("当前环境无法创建符号链接：%v", err)
		}
		t.Cleanup(func() {
			if _, err := os.Stat(outside); err != nil {
				t.Error(err)
			}
		})
		if err := os.Link(outside, filepath.Join(target, "hardlink.md")); err != nil {
			t.Logf("当前环境无法创建硬链接：%v", err)
		}
	}
	entry.index.Changed("目录")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		matches, err := entry.index.Query(ctx, "uniqueword", "all", 10)
		if err == nil && len(matches.Entries) == 1 {
			break
		}
		if ctx.Err() != nil {
			t.Fatal("搜索索引未就绪", err)
		}
		time.Sleep(20 * time.Millisecond)
	}
	token, bearer, err := app.accounts.CreateAccessToken(admin.ID, entry.id, "read-only", 0, auth.TokenPermissions{Files: "read", Search: "none", Trash: "none"})
	check(err)
	_, noFiles, err := app.accounts.CreateAccessToken(admin.ID, entry.id, "search-only", 0, auth.TokenPermissions{Files: "none", Search: "read", Trash: "none"})
	check(err)
	withToken := func(method, url, secret string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/api/v1"+url, nil)
		r.Header.Set("Authorization", "Bearer "+secret)
		w := httptest.NewRecorder()
		app.handler.ServeHTTP(w, r)
		return w
	}
	demoTestStatus(t, app.call(demoTestSession{}, "GET", "/workspace/archive", nil), 401, "unauthenticated")
	demoTestStatus(t, withToken("GET", "/workspace/archive", noFiles), 403, "token_forbidden")
	demoTestStatus(t, withToken("POST", "/user/erase/verify", bearer), 403, "token_forbidden")
	for _, w := range []*httptest.ResponseRecorder{app.call(admin, "GET", "/workspace/archive", nil), withToken("GET", "/workspace/archive", bearer)} {
		demoTestStatus(t, w, 200, "")
		kind, disposition, err := mime.ParseMediaType(w.Header().Get("Content-Disposition"))
		if err != nil || kind != "attachment" || disposition["filename"] != "folio-admin-20261203.zip" {
			t.Fatal(kind, disposition, err)
		}
		archive, err := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
		check(err)
		files := map[string]string{}
		for _, file := range archive.File {
			r, err := file.Open()
			check(err)
			data, err := io.ReadAll(r)
			check(err)
			check(r.Close())
			files[file.Name] = string(data)
		}
		if !reflect.DeepEqual(files, map[string]string{"目录/": "", "目录/空/": "", "目录/笔记.md": content}) {
			t.Fatal(files)
		}
	}
	archiveSize := app.call(admin, "GET", "/workspace/archive", nil).Body.Len()
	_, err = app.accounts.Database().Exec(`UPDATE account SET username='归档' WHERE id=?`, admin.ID)
	check(err)
	head := app.call(admin, "HEAD", "/workspace/archive", nil)
	demoTestStatus(t, head, 200, "")
	cd := head.Header().Get("Content-Disposition")
	_, attrs, err := mime.ParseMediaType(cd)
	check(err)
	if attrs["filename"] != "folio-归档-20261203.zip" || head.Body.Len() != 0 {
		t.Fatal(cd, head.Body.Len())
	}
	_, err = app.accounts.Database().Exec(`UPDATE account SET username='admin' WHERE id=?`, admin.ID)
	check(err)
	usage, err := app.handler.traffic.usage(admin.ID, 0, now())
	check(err)
	if usage.Categories[trafficExports] != int64(3*archiveSize) {
		t.Fatal(usage)
	}
	_, err = app.accounts.Database().Exec(`UPDATE account SET traffic_quota=1 WHERE id=?`, admin.ID)
	check(err)
	demoTestStatus(t, app.call(admin, "GET", "/workspace/archive", nil), 429, "traffic_exceeded")
	check(app.handler.traffic.flush())
	app.handler.traffic.add(admin.ID, trafficAPI, 1)

	verify := func() string {
		t.Helper()
		w := app.call(admin, "POST", "/user/erase/verify", map[string]string{"password": demoTestAdminPassword})
		demoTestStatus(t, w, 200, "")
		var body map[string]string
		check(json.Unmarshal(w.Body.Bytes(), &body))
		return body["proof"]
	}
	erase := func(password, proof string, status int, code string) {
		t.Helper()
		demoTestStatus(t, app.call(admin, "POST", "/user/erase", map[string]string{"password": password, "proof": proof}), status, code)
	}
	erase(demoTestAdminPassword, "", 403, "erase_not_verified")
	demoTestStatus(t, app.call(admin, "POST", "/user/erase/verify", map[string]string{"password": "incorrect"}), 403, "invalid_password")
	proof := verify()
	elapsed.Add(int64(59 * time.Second))
	erase(demoTestAdminPassword, proof, 403, "erase_not_verified")
	elapsed.Add(int64(4*time.Minute + 2*time.Second))
	erase(demoTestAdminPassword, proof, 403, "erase_not_verified")
	proof = verify()
	elapsed.Add(int64(time.Minute))
	erase("incorrect", proof, 403, "invalid_password")
	erase(demoTestAdminPassword, proof, 403, "erase_not_verified")
	proof = verify()
	elapsed.Add(int64(5 * time.Minute))
	entry.gate.Lock()
	demoTestStatus(t, app.call(admin, "POST", "/files", map[string]string{"path": "not-created.md", "content": ""}), 409, "operation_in_progress")
	entry.gate.Unlock()
	erase(demoTestAdminPassword, proof, 204, "")
	usage, err = app.handler.traffic.usage(admin.ID, 0, now())
	check(err)
	if usage.Used != 0 {
		t.Fatal(usage)
	}
	for table, filter := range map[string]string{
		"history_files": "owner=1", "history_versions": "owner=1", "history_pending": "owner=1", "shares": "owner=1", "grants": "1=1", "traffic_usage": "account_id=1",
	} {
		var rows int
		check(app.accounts.Database().QueryRow("SELECT count(*) FROM " + table + " WHERE " + filter).Scan(&rows))
		if rows != 0 {
			t.Fatalf("%s：仍有 %d 行", table, rows)
		}
	}
	erase(demoTestAdminPassword, proof, 403, "erase_not_verified")
	_, count, err = owner.List("", 0, 10)
	check(err)
	if count != 0 {
		t.Fatal("工作区未清空")
	}
	_, count, err = owner.TrashList(0, 10)
	check(err)
	if count != 0 {
		t.Fatal("回收站未清空")
	}
	breakdown, err := owner.StorageDetails(context.Background())
	check(err)
	for _, c := range breakdown.Categories {
		if c.Key != "index" && c.Bytes != 0 {
			t.Fatal(c)
		}
	}
	matches, err := entry.index.Query(context.Background(), "uniqueword", "all", 10)
	check(err)
	if len(matches.Entries) != 0 {
		t.Fatal(matches)
	}
	demoTestStatus(t, app.call(admin, "GET", "/auth/me", nil), 200, "")
	_, access, err := app.accounts.ValidateAccessTokenID(token.ID)
	check(err)
	if access.WorkspaceID != entry.id {
		t.Fatal("令牌的工作区发生变化")
	}
	account, err := app.accounts.User(admin.ID)
	check(err)
	if account.Quota != auth.DefaultQuota || account.TrafficQuota != 1 {
		t.Fatal(account)
	}
	_, err = otherEntry.store.Read("other.md")
	check(err)
	app.restart(false)
	demoTestStatus(t, app.call(admin, "GET", "/workspace/tree", nil), 200, "")
}
