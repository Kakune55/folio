package httpapi

import (
	"context"
	"encoding/json"
	"folio/internal/auth"
	"folio/internal/config"
	"folio/internal/s3test"
	"folio/internal/sharing"
	"folio/internal/storage"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestS3AccountsDownloadSharingAndSearch(t *testing.T) {

	fake := &s3test.Server{Objects: map[string]s3test.Object{}}
	server := httptest.NewServer(fake)
	defer server.Close()
	base := t.TempDir()
	d := filepath.Join(base, "data")
	if err := os.Mkdir(d, 0700); err != nil {
		t.Fatal(err)
	}
	a, err := auth.Open(d, "s3-integration-password")
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	cfg := config.Config{StorageBackend: "s3", S3: storage.S3Options{AccessKey: "test-key", SecretKey: "test-secret", Bucket: "bucket", Endpoint: server.URL, Prefix: "folio", PathStyle: true}, Workspace: filepath.Join(base, "no-local-workspace"), AppData: d, Limits: storage.DefaultLimits, IndexLimit: 1 << 20}
	h, err := NewAccounts(fstest.MapFS{}, cfg, a)
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close()
	entry, err := h.get(1)
	if err != nil {
		t.Fatal(err)
	}
	rev, err := entry.store.Write("note.md", "# 远端索引测试\r\n", "", true)
	if err != nil {
		t.Fatal(err)
	}
	entry.index.Changed("note.md")
	_, secret, err := a.CreateAccessToken(1, entry.id, "integration", 0, auth.TokenPermissions{Files: "write", Search: "read", Trash: "write"})
	if err != nil {
		t.Fatal(err)
	}
	for _, route := range []string{"/files/content?path=note.md", "/files/download?path=note.md"} {
		r := httptest.NewRequest("GET", "/api/v1"+route, nil)
		r.Header.Set("Authorization", "Bearer "+secret)
		response := httptest.NewRecorder()
		h.ServeHTTP(response, r)
		if response.Code != 200 || !strings.Contains(response.Body.String(), "远端索引测试") {
			t.Fatal(route, response.Code, response.Body.String())
		}
	}
	r := httptest.NewRequest("GET", "/api/v1/files/download?path=note.md", nil)
	r.Header.Set("Authorization", "Bearer "+secret)
	r.Header.Set("Range", "bytes=0-2")
	response := httptest.NewRecorder()
	h.ServeHTTP(response, r)
	if response.Code != 206 || response.Body.Len() != 3 {
		t.Fatal("Range 不可用", response.Code, response.Body.String())
	}
	f, _, got, err := openMCPDownload(t.Context(), entry.store, "note.md", 1000)
	if err != nil || got != rev {
		t.Fatal(got, err)
	}
	data, _ := io.ReadAll(f)
	f.Close()
	if !strings.Contains(string(data), "远端索引测试") {
		t.Fatal(string(data))
	}
	share, err := h.shares.Save(1, "", sharing.Input{Title: "测试分享", Root: "note.md", Mode: "snapshot", Files: []storage.BundleFile{{Path: "note.md", Revision: rev}}})
	if err != nil {
		t.Fatal(err)
	}
	_, grant, err := h.shares.Enter(share.ID, "", "", "test")
	if err != nil {
		t.Fatal(err)
	}
	bundle, _, err := h.shares.File(share.ID, grant, share.Files[0].ID)
	if err != nil || string(bundle.Data) != string(data) {
		t.Fatal(bundle, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		result, e := entry.index.Query(ctx, "远端", "all", 20)
		if e == nil && len(result.Entries) > 0 {
			break
		}
		if ctx.Err() != nil {
			t.Fatal("S3 索引未就绪", e)
		}
		time.Sleep(20 * time.Millisecond)
	}
	if _, err = os.Stat(cfg.Workspace); !os.IsNotExist(err) {
		t.Fatal("创建了本地正文目录", err)
	}
	cookie, _, err := a.Login("admin", "s3-integration-password", "", "test")
	if err != nil {
		t.Fatal(err)
	}
	r = httptest.NewRequest("GET", "/api/v1/admin/disk", nil)
	r.AddCookie(&http.Cookie{Name: cookieName, Value: cookie})
	response = httptest.NewRecorder()
	h.ServeHTTP(response, r)
	if response.Code != 200 {
		t.Fatal(response.Code, response.Body.String())
	}
	var disk map[string]storage.DiskUsage
	if err = json.Unmarshal(response.Body.Bytes(), &disk); err != nil || disk["workspace"].Bytes == 0 || disk["workspace"].VolumeError == "" {
		t.Fatal(disk, err)
	}
}

func TestAccountsQuotaIncludesLocalIndexForBothBackends(t *testing.T) {
	for _, kind := range []string{"local", "s3"} {
		t.Run(kind, func(t *testing.T) {
			base := t.TempDir()
			workspace := filepath.Join(base, "workspace")
			data := filepath.Join(base, "data")
			for _, dir := range []string{workspace, data} {
				if err := os.Mkdir(dir, 0700); err != nil {
					t.Fatal(err)
				}
			}
			a, err := auth.Open(data, "quota-index-integration-password")
			if err != nil {
				t.Fatal(err)
			}
			defer a.Close()
			cfg := config.Config{StorageBackend: kind, Workspace: workspace, AppData: data, Limits: storage.DefaultLimits, IndexLimit: 1 << 20}
			if kind == "s3" {
				server := httptest.NewServer(&s3test.Server{Objects: map[string]s3test.Object{}})
				defer server.Close()
				cfg.S3 = storage.S3Options{AccessKey: "key", SecretKey: "secret", Endpoint: server.URL, Bucket: "bucket", PathStyle: true}
			}
			h, err := NewAccounts(fstest.MapFS{}, cfg, a)
			if err != nil {
				t.Fatal(err)
			}
			defer h.Close()
			entry, err := h.get(1)
			if err != nil {
				t.Fatal(err)
			}
			// 停止后台任务使磁盘统计稳定，保留真实索引文件和生产计费回调。
			if err = entry.index.Close(); err != nil {
				t.Fatal(err)
			}
			var expected int64
			for _, suffix := range []string{"", "-wal", "-shm", "-journal"} {
				info, e := os.Stat(filepath.Join(data, "1", "search.db"+suffix))
				if os.IsNotExist(e) {
					continue
				}
				if e != nil {
					t.Fatal(e)
				}
				expected += info.Size()
			}
			if expected == 0 {
				t.Fatal("未创建索引数据库")
			}
			usage, err := h.options().UserUsage(1)
			if err != nil || usage.Used != expected {
				t.Fatal(usage, expected, err)
			}
			details, err := entry.store.StorageDetails(context.Background())
			if err != nil || details.Used != expected {
				t.Fatal(details, expected, err)
			}
			u, err := a.User(1)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = a.SaveUser(1, auth.UserInput{Username: u.Username, Enabled: true, Quota: expected}); err != nil {
				t.Fatal(err)
			}
			if _, err = entry.store.Write("blocked.md", "1", "", true); err == nil {
				t.Fatal("索引已占满额度却允许新建")
			}
		})
	}
}

func TestS3TransferRangesAndMetadata(t *testing.T) {
	fake := &s3test.Server{Objects: map[string]s3test.Object{}}
	srv := httptest.NewServer(fake)
	defer srv.Close()
	backend, err := storage.NewS3(context.Background(), storage.S3Options{AccessKey: "test", SecretKey: "test", Bucket: "bucket", Endpoint: srv.URL, PathStyle: true})
	if err != nil {
		t.Fatal(err)
	}
	workspace, err := backend.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	a := &api{Options: Options{Workspace: workspace}}
	audio := "RIFF\x00\x04\x00\x00WAVE" + strings.Repeat("a", 1024)
	if _, err := workspace.Upload("", "recording.wav", strings.NewReader(audio), false); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("GET", "/?path=recording.wav", nil)
	req.Header.Set("Range", "bytes=8-11")
	audioResponse := httptest.NewRecorder()
	a.serveFile(audioResponse, req, true)
	if audioResponse.Code != 206 || audioResponse.Header().Get("Content-Type") != "audio/wav" || audioResponse.Body.String() != "WAVE" {
		t.Fatal(audioResponse.Code, audioResponse.Header(), audioResponse.Body.String())
	}
	data := "%PDF-1.7\n" + strings.Repeat("abcdefgh", 1<<17)
	if _, err := workspace.Upload("", "doc.pdf", strings.NewReader(data), false); err != nil {
		t.Fatal(err)
	}
	start := fake.GetBytes
	m, err := workspace.Metadata("doc.pdf")
	if err != nil || m.Viewer != "pdf" || fake.GetBytes-start != 512 {
		t.Fatal(m, err, fake.GetBytes-start)
	}
	for _, tc := range []struct {
		method, span string
		preview      bool
		status       int
		want         string
		cost         int64
	}{
		{"HEAD", "", false, 200, "", 0},
		{"GET", "bytes=1001-1010", true, 206, data[1001:1011], 522},
		{"GET", "bytes=3000-99999", false, 206, data[3000:100000], 97000},
		{"GET", "bytes=-50", false, 206, data[len(data)-50:], 50},
		{"GET", "bytes=9999999-", false, 416, "", 0},
		{"GET", "bytes=1-2,100-102", false, 206, "", 5},
		{"GET", "", false, 200, data, int64(len(data))},
	} {
		start = fake.GetBytes
		req := httptest.NewRequest(tc.method, "/?path=doc.pdf", nil)
		req.Header.Set("Range", tc.span)
		w := httptest.NewRecorder()
		a.serveFile(w, req, tc.preview)
		if w.Code != tc.status || fake.GetBytes-start != tc.cost || (tc.want != "" && w.Body.String() != tc.want) {
			t.Fatalf("%s %s: status=%d bytes=%d upstream=%d", tc.method, tc.span, w.Code, w.Body.Len(), fake.GetBytes-start)
		}
	}
}

func TestS3VerifiedShareAndTicket(t *testing.T) {
	e := newMCPDownloadEnv(t)
	fake := &s3test.Server{Objects: map[string]s3test.Object{}}
	srv := httptest.NewServer(fake)
	defer srv.Close()
	backend, err := storage.NewS3(t.Context(), storage.S3Options{AccessKey: "test", SecretKey: "test", Bucket: "bucket", Endpoint: srv.URL, PathStyle: true})
	if err != nil {
		t.Fatal(err)
	}
	defer backend.Close()
	w, err := backend.OpenUser(e.user.ID)
	if err != nil {
		t.Fatal(err)
	}
	data := "%PDF-1.7\n" + strings.Repeat("abcdef0123456789", 1<<18)
	_, rev, err := w.UploadConditional("", "raw.bin", strings.NewReader(data), false, "", true)
	if err != nil {
		t.Fatal(err)
	}
	e.service.workspace = func(int64) (storage.Workspace, string, error) { return w, e.workspaceID, nil }
	ticket, info := e.issue(t)
	if info["revision"] != rev || info["mediaType"] != "application/pdf" {
		t.Fatal("签发版本或类型错误")
	}
	if resp := e.get(ticket, "GET", ""); resp.Code != 200 || resp.Body.String() != data {
		t.Fatal(resp.Code, resp.Body.Len())
	}
	stale, _ := e.issue(t)
	shares, err := sharing.Open(e.auth.Database(), func(int64) (storage.Workspace, bool, error) { return w, true, nil })
	if err != nil {
		t.Fatal(err)
	}
	defer shares.Close()
	mux := http.NewServeMux()
	a := api{Options: Options{Shares: shares}}
	a.registerSharing(mux)
	makeShare := func(mode string) (*sharing.Record, string) {
		rec, err := shares.Save(e.user.ID, "", sharing.Input{Title: "文档", Root: "raw.bin", Mode: mode, Files: []storage.BundleFile{{Path: "raw.bin", Revision: rev}}})
		if err != nil {
			t.Fatal(err)
		}
		_, grant, err := shares.Enter(rec.ID, "", "", "test")
		if err != nil {
			t.Fatal(err)
		}
		return rec, grant
	}
	live, liveGrant := makeShare("live")
	before := fake.Copies
	snapshot, snapGrant := makeShare("snapshot")
	if fake.Copies-before != 2 {
		t.Fatal("快照没有经过条件暂存和发布")
	}
	request := func(rec *sharing.Record, grant string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", "/api/v1/public/shares/"+rec.ID+"/files/"+rec.Files[0].ID+"/preview", nil)
		req.AddCookie(&http.Cookie{Name: "folio_share_access", Value: grant})
		req.Header.Set("Range", "bytes=513-522")
		resp := httptest.NewRecorder()
		mux.ServeHTTP(resp, req)
		return resp
	}
	start := fake.GetBytes
	if resp := request(live, ""); resp.Code != 403 || fake.GetBytes != start {
		t.Fatal("未授权访问读取了对象", resp.Code)
	}
	if resp := request(live, liveGrant); resp.Code != 206 || resp.Body.String() != data[513:523] || fake.GetBytes-start != 522 {
		t.Fatal(resp.Code, resp.Body.Len(), fake.GetBytes-start)
	}
	if _, err = w.Write("raw.bin", "changed", rev, false); err != nil {
		t.Fatal(err)
	}
	if resp := e.get(stale, "GET", ""); resp.Code != 412 || downloadErrorCode(t, resp, "changed") != "revision_conflict" {
		t.Fatal("旧票据未被拒绝", resp.Code)
	}
	if resp := request(snapshot, snapGrant); resp.Code != 206 || resp.Body.String() != data[513:523] {
		t.Fatal("快照随来源改变", resp.Code)
	}
	if _, err := shares.Import(snapshot.ID, snapGrant, snapshot.Files[0].ID, e.user.ID, "转存"); err != nil {
		t.Fatal(err)
	}
	if got, err := w.EntryRevision("转存/raw.bin"); err != nil || got.Revision != rev {
		t.Fatal(got, err)
	}
	// 即便对象服务返回相同 ETag，请求范围外的字节损坏也必须阻止交付。
	fake.Mu.Lock()
	obj := fake.Objects[snapshot.Payload+"/raw.bin"]
	if len(obj.Data) != len(data) {
		fake.Mu.Unlock()
		t.Fatal("没有找到待注入损坏的快照对象")
	}
	obj.Data[len(obj.Data)-1] ^= 1
	fake.Mu.Unlock()
	if _, err := shares.Import(snapshot.ID, snapGrant, snapshot.Files[0].ID, e.user.ID, "损坏"); err == nil {
		t.Fatal("转存了损坏的快照")
	}
	if resp := request(snapshot, snapGrant); resp.Code != 412 || resp.Header().Get("Content-Range") != "" {
		t.Fatal("交付了损坏的快照片段", resp.Code)
	}
}
