package storage

import (
	"context"
	"fmt"
	"folio/internal/s3test"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func newRemote(t testing.TB) (*S3Backend, *s3test.Server, S3Options) {
	t.Helper()

	fake := &s3test.Server{Objects: map[string]s3test.Object{}}
	server := httptest.NewServer(fake)
	t.Cleanup(server.Close)
	opts := S3Options{AccessKey: "test-key", SecretKey: "test-secret", Bucket: "bucket", Endpoint: server.URL, Region: "us-east-1", Prefix: "folio", PathStyle: true}
	backend, err := NewS3(context.Background(), opts)
	if err != nil {
		t.Fatal(err)
	}
	return backend, fake, opts
}
func TestS3WorkspaceRoundTripAndIsolation(t *testing.T) {
	b, f, _ := newRemote(t)
	w, err := b.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	w.SetQuota(func() (int64, error) { return 10000, nil })
	if err = w.Mkdir("笔记"); err != nil {
		t.Fatal(err)
	}
	source := "\ufeff# 原文\r\n下一行\r"
	rev, err := w.Write("笔记/a.md", source, "", true)
	if err != nil {
		t.Fatal(err)
	}
	content, err := w.Read("笔记/a.md")
	if err != nil || content.Content != source || content.Revision != rev {
		t.Fatal(content, err)
	}
	_, err = w.Write("笔记/a.md", "覆盖", "", true)
	code(t, err, "target_exists")
	_, err = w.Write("笔记/a.md", "覆盖", "stale", false)
	code(t, err, "revision_conflict")
	if _, err = w.Read(".folio/layout"); err == nil {
		t.Fatal("内部路径可读")
	}
	if err = w.Mkdir("笔记/a.md/child"); err == nil {
		t.Fatal("文件被当成目录")
	}
	download, m, err := w.ReadDownload("笔记/a.md", false, 1000)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(download)
	download.Close()
	if string(body) != source || m.Viewer != "markdown" {
		t.Fatal(string(body), m)
	}
	entries, n, err := w.List("", 0, 100)
	if err != nil || n != 1 || entries[0].Name != "笔记" {
		t.Fatal(entries, n, err)
	}
	result, err := w.EntryRevision("笔记")
	if err != nil {
		t.Fatal(err)
	}
	if err = w.Move("笔记", "归档", result.Revision); err != nil {
		t.Fatal(err)
	}
	rec, err := w.Trash("归档/a.md", rev)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = w.Read("归档/a.md"); !isCode(err, "not_found") {
		t.Fatal(err)
	}
	u, err := w.Usage()
	if err != nil || u.Used != int64(len(source)) {
		t.Fatal(u, err)
	}
	if _, err = w.Restore(rec.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = w.Restore(rec.ID); !isCode(err, "trash_not_found") {
		t.Fatal(err)
	}
	all, err := w.ReadBundle([]BundleFile{{Path: "归档/a.md", Revision: rev}})
	if err != nil {
		t.Fatal(err)
	}
	committed := false
	if err = w.PublishSnapshot("snapshot", all, func() error { committed = true; return nil }); err != nil || !committed {
		t.Fatal(err)
	}
	snapshot, err := w.ReadSnapshot("snapshot", []BundleFile{{Path: "归档/a.md", Revision: rev}})
	if err != nil || string(snapshot[0].Data) != source {
		t.Fatal(snapshot, err)
	}
	if _, err = w.ImportBundle("转存", snapshot); err != nil {
		t.Fatal(err)
	}
	detail, err := w.StorageDetails(context.Background())
	if err != nil || detail.Used != int64(3*len(source)) {
		t.Fatal(detail, err)
	}
	other, err := b.OpenUser(2)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = other.Read("归档/a.md"); !isCode(err, "not_found") {
		t.Fatal(err)
	}
	if err = w.RemoveSnapshot("snapshot"); err != nil {
		t.Fatal(err)
	}
	f.Mu.Lock()
	Pages := f.Pages
	f.Mu.Unlock()
	if Pages < 2 {
		t.Fatal("没有实际覆盖分页")
	}
}
func TestS3RecoverInterruptedMoveBeforeReads(t *testing.T) {
	b, f, opts := newRemote(t)
	w, err := b.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	if err = w.Mkdir("src"); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"a.md", "b.md"} {
		if _, err = w.Write("src/"+name, name, "", true); err != nil {
			t.Fatal(err)
		}
	}
	rev, err := w.EntryRevision("src")
	if err != nil {
		t.Fatal(err)
	}
	f.Mu.Lock()
	f.FailDelete = "src/b.md"
	f.Mu.Unlock()
	if err = w.Move("src", "dst", rev.Revision); err == nil {
		t.Fatal("注入的删除故障未报告")
	}
	if _, _, err = w.List("", 0, 100); err == nil {
		t.Fatal("故障未解除时暴露半完成目录")
	}
	f.Mu.Lock()
	f.FailDelete = ""
	f.Mu.Unlock()
	reopened, err := NewS3(context.Background(), opts)
	if err != nil {
		t.Fatal(err)
	}
	restored, err := reopened.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"a.md", "b.md"} {
		c, e := restored.Read("dst/" + name)
		if e != nil || c.Content != name {
			t.Fatal(c, e)
		}
	}
	entries, n, err := restored.List("", 0, 100)
	if err != nil || n != 1 || entries[0].Name != "dst" {
		t.Fatal(entries, n, err)
	}
	f.Mu.Lock()
	defer f.Mu.Unlock()
	for key := range f.Objects {
		if strings.Contains(key, "/operations/") {
			t.Fatal("恢复后遗留日志", key)
		}
	}
}
func TestS3RejectsUnsupportedConditionsAndConcurrentOverwrite(t *testing.T) {
	b, f, _ := newRemote(t)
	f.IgnoreConditions = true
	if _, err := b.OpenUser(1); err == nil {
		t.Fatal("接受不执行条件请求的服务")
	}
	f.IgnoreConditions = false
	w, err := b.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	rev, err := w.Write("a.md", "original", "", true)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	success := 0
	var mu sync.Mutex
	for range 4 {
		wg.Go(func() {
			_, e := w.Write("a.md", "next", rev, false)
			if e == nil {
				mu.Lock()
				success++
				mu.Unlock()
			} else if !isCode(e, "revision_conflict") {
				t.Error(e)
			}
		})
	}
	wg.Wait()
	if success != 1 {
		t.Fatal(success)
	}
}

func TestS3QuotaRestoreCollisionAndPurge(t *testing.T) {
	b, _, _ := newRemote(t)
	w, err := b.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	w.SetQuota(func() (int64, error) { return 6, nil })
	rev, err := w.Write("a.md", "123456", "", true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = w.Write("b.md", "x", "", true); !isCode(err, "quota_exceeded") {
		t.Fatal(err)
	}
	rec, err := w.Trash("a.md", rev)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = w.Write("b.md", "x", "", true); !isCode(err, "quota_exceeded") {
		t.Fatal("回收释放了额度", err)
	}
	w.SetQuota(func() (int64, error) { return 10, nil })
	if _, err = w.Write("a.md", "new", "", true); err != nil {
		t.Fatal(err)
	}
	if _, err = w.Restore(rec.ID); !isCode(err, "target_exists") {
		t.Fatal("还原覆盖同名文件", err)
	}
	content, err := w.Read("a.md")
	if err != nil || content.Content != "new" {
		t.Fatal(content, err)
	}
	if err = w.Purge(rec.ID); err != nil {
		t.Fatal(err)
	}
	u, err := w.Usage()
	if err != nil || u.Used != 3 {
		t.Fatal(u, err)
	}
}

func TestS3RefusesDamagedTrashAndBundlePathCollision(t *testing.T) {
	b, f, _ := newRemote(t)
	w, err := b.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	rev, err := w.Write("a.md", "original", "", true)
	if err != nil {
		t.Fatal(err)
	}
	rec, err := w.Trash("a.md", rev)
	if err != nil {
		t.Fatal(err)
	}
	f.Mu.Lock()
	key := "folio/1/.folio/trash/" + rec.ID + "/payload"
	obj := f.Objects[key]
	obj.Data = []byte("损坏")
	f.Objects[key] = obj
	f.Mu.Unlock()
	if _, err = w.Restore(rec.ID); !isCode(err, "trash_damaged") {
		t.Fatal("损坏载荷被发布", err)
	}
	if _, err = w.ImportBundle("invalid", []BundleFile{{Path: "a", Data: []byte("file")}, {Path: "a/b", Data: []byte("child")}}); !isCode(err, "path_invalid") {
		t.Fatal("发布了文件/目录同名冲突", err)
	}
}

func TestMinioStaticSigningAndConditionalDelete(t *testing.T) {
	fake := &s3test.Server{Objects: map[string]s3test.Object{}}
	var mu sync.Mutex
	var signedPut, signedDelete bool
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		if r.Method == "PUT" && strings.Contains(r.Header.Get("Authorization"), "Credential=folio-key/") {
			signedPut = true
		}
		if r.Method == "DELETE" {
			if r.Header.Get("If-Match") == "" || !strings.Contains(r.URL.Query().Get("X-Amz-SignedHeaders"), "if-match") || !strings.HasPrefix(r.URL.Query().Get("X-Amz-Credential"), "folio-key/") {
				t.Error("条件删除未绑定签名头和显式 Key")
			}
			signedDelete = true
		}
		mu.Unlock()
		fake.ServeHTTP(w, r)
	}))
	defer endpoint.Close()
	backend, err := NewS3(context.Background(), S3Options{AccessKey: "folio-key", SecretKey: "folio-secret", Bucket: "bucket", Endpoint: endpoint.URL, PathStyle: true})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = backend.OpenUser(1); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if !signedPut || !signedDelete {
		t.Fatal("没有覆盖静态签名或条件删除")
	}
}

func TestMinioReadsEmptyAndSmallObjects(t *testing.T) {
	b, _, _ := newRemote(t)
	w, err := b.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	for _, size := range []int{0, 1, 2, 3, 4, 511, 512, 513} {
		t.Run(fmt.Sprint(size), func(t *testing.T) {
			name := fmt.Sprintf("size-%d.md", size)
			body := strings.Repeat("x", size)
			rev, e := w.Write(name, body, "", true)
			if e != nil {
				t.Fatal(e)
			}
			content, e := w.Read(name)
			if e != nil || content.Content != body || content.Revision != rev {
				t.Fatal("小对象原始字节不一致", e)
			}
		})
	}
}

func TestMinioReadRejectsVersionChangeBetweenMetadataAndBody(t *testing.T) {
	fake := &s3test.Server{Objects: map[string]s3test.Object{}}
	var mu sync.Mutex
	change := false
	endpoint := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		mutate := change && r.Method == "GET" && strings.HasSuffix(r.URL.Path, "/a.md")
		if mutate {
			change = false
		}
		mu.Unlock()
		if mutate {
			fake.Mu.Lock()
			o := fake.Objects["1/a.md"]
			o.Data = []byte("changed")
			o.ETag = "\"changed-version\""
			fake.Objects["1/a.md"] = o
			fake.Mu.Unlock()
		}
		fake.ServeHTTP(w, r)
	}))
	defer endpoint.Close()
	backend, err := NewS3(context.Background(), S3Options{AccessKey: "test-key", SecretKey: "test-secret", Bucket: "bucket", Endpoint: endpoint.URL, PathStyle: true})
	if err != nil {
		t.Fatal(err)
	}
	store, err := backend.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = store.Write("a.md", "original", "", true); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	change = true
	mu.Unlock()
	if _, err = store.Read("a.md"); !isCode(err, "revision_conflict") {
		t.Fatal("版本变化后交付了混合读取结果", err)
	}
}

func TestS3UploadDoesNotBlockEditing(t *testing.T) {
	b, _, _ := newRemote(t)
	w, err := b.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	rev, err := w.Write("note.md", "before", "", true)
	if err != nil {
		t.Fatal(err)
	}
	in, out := io.Pipe()
	defer out.Close()
	defer in.Close()
	result := make(chan error, 1)
	go func() { _, _, e := w.UploadConditional("", "note.md", in, false, rev, false); result <- e }()
	if _, err := io.WriteString(out, "stale"); err != nil {
		t.Fatal(err)
	}
	saved := make(chan error, 1)
	go func() { _, e := w.Write("note.md", "saved", rev, false); saved <- e }()
	select {
	case err := <-saved:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("慢上传阻塞保存")
	}
	code(t, w.EraseData(), "operation_in_progress")
	out.Close()
	code(t, <-result, "revision_conflict")
	got, err := w.Read("note.md")
	if err != nil || got.Content != "saved" {
		t.Fatal(got, err)
	}
	if len(b.uploads) != 0 {
		t.Fatal("没有释放暂存名额")
	}
}

func TestS3TransferPinnedAndCanceled(t *testing.T) {
	b, _, _ := newRemote(t)
	w, err := b.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	rev, err := w.Write("note.md", "old", "", true)
	if err != nil {
		t.Fatal(err)
	}
	s := w.(*S3Store)
	transfer, err := s.OpenTransfer(context.Background(), "note.md", false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = w.Write("note.md", "new", rev, false); err != nil {
		t.Fatal(err)
	}
	_, err = transfer.Open(1, 1)
	code(t, err, "revision_conflict")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	transfer, err = s.OpenTransfer(ctx, "note.md", false)
	if err != nil {
		t.Fatal(err)
	}
	cancel()
	if _, err := transfer.Open(0, 3); err == nil {
		t.Fatal("已取消的请求仍能读取")
	}
}

func TestS3ScopedListingAndIndex(t *testing.T) {
	b, f, _ := newRemote(t)
	w, err := b.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	if err = w.Mkdir("small"); err != nil {
		t.Fatal(err)
	}
	rev, err := w.Write("small/note.md", "content", "", true)
	if err != nil {
		t.Fatal(err)
	}
	f.Mu.Lock()
	sample := f.Objects["folio/1/small/note.md"]
	for i := range 40 {
		f.Objects[fmt.Sprintf("folio/1/other/nested/%d.md", i)] = sample
	}
	start := f.Pages
	bytesBefore := f.GetBytes
	f.Mu.Unlock()
	entries, n, err := w.List("small", 0, 10)
	if err != nil || n != 1 || entries[0].Name != "note.md" || f.Pages-start != 1 {
		t.Fatal(entries, n, err, f.Pages-start)
	}
	entries, n, err = w.List("", 0, 10)
	if err != nil || n != 2 || entries[0].Kind != "directory" || entries[0].Name != "other" || f.Pages-start != 3 {
		t.Fatal(entries, n, err, f.Pages-start)
	}
	start = f.Pages
	var stamp string
	err = w.ScanPath(context.Background(), "small/note.md", func(e IndexEntry) error { stamp = e.Stamp; return nil })
	if err != nil || stamp == "" || f.GetBytes != bytesBefore || f.Pages-start > 1 {
		t.Fatal(err, stamp, f.GetBytes-bytesBefore, f.Pages-start)
	}
	if _, err = w.Write("small/note.md", "changed", rev, false); err != nil {
		t.Fatal(err)
	}
	if _, err = w.ReadIndexText("small/note.md", stamp, 1<<20); !isCode(err, "file_changed") {
		t.Fatal("索引使用了过期版本", err)
	}
	if _, err = w.Write("other", "conflict", "", true); !isCode(err, "target_exists") {
		t.Fatal("隐式目录被覆盖", err)
	}
}

func TestS3CopySelectionAndTransferCost(t *testing.T) {
	for _, compat := range []bool{false, true} {
		t.Run(fmt.Sprint("ignore-conditions-", compat), func(t *testing.T) {
			b, f, _ := newRemote(t)
			f.IgnoreCopyConditions = compat
			w, err := b.OpenUser(1)
			if err != nil {
				t.Fatal(err)
			}
			if w.(*S3Store).serverCopy == compat {
				t.Fatal("未识别双条件复制能力")
			}
			content := strings.Repeat("abcdef", 128<<10)
			rev, err := w.Write("原件 + foo.md", content, "", true)
			if err != nil {
				t.Fatal(err)
			}
			before, copies := f.GetBytes, f.Copies
			if err = w.Move("原件 + foo.md", "target.md", rev); err != nil {
				t.Fatal(err)
			}
			expected := 2
			copyCalls := 1
			if compat {
				expected++
				copyCalls = 0
			}
			if f.GetBytes-before != int64(len(content)*expected) || f.Copies-copies != copyCalls {
				t.Fatal("实际下载字节与复制次数", f.GetBytes-before, f.Copies-copies)
			}
			got, err := w.Read("target.md")
			if err != nil || got.Revision != rev {
				t.Fatal("目标版本不一致", err)
			}
		})
	}
}

func TestS3CopyRetainsAllSourcesOnConflict(t *testing.T) {
	b, f, _ := newRemote(t)
	w, err := b.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	if err = w.Mkdir("source"); err != nil {
		t.Fatal(err)
	}
	if _, err = w.Write("source/note", "source", "", true); err != nil {
		t.Fatal(err)
	}
	if _, err = w.Write("external", "unrelated", "", true); err != nil {
		t.Fatal(err)
	}
	s := w.(*S3Store)
	_, _, items, err := s.inspect("source")
	if err != nil {
		t.Fatal(err)
	}
	op, err := movePlan("source", "dest", "move", items)
	if err != nil {
		t.Fatal(err)
	}
	f.Mu.Lock()
	f.Objects["folio/1/dest/note"] = f.Objects["folio/1/external"]
	f.Mu.Unlock()
	code(t, s.run(op), "revision_conflict")
	f.Mu.Lock()
	defer f.Mu.Unlock()
	if _, ok := f.Objects["folio/1/source/"]; !ok || string(f.Objects["folio/1/source/note"].Data) != "source" || string(f.Objects["folio/1/dest/note"].Data) != "unrelated" {
		t.Fatal("冲突后删除了源对象或覆盖了目标")
	}
}

type cancelPartReader struct {
	io.ReaderAt
	cancel context.CancelFunc
}

func (r cancelPartReader) ReadAt(p []byte, off int64) (int, error) {
	r.cancel()
	return r.ReaderAt.ReadAt(p, off)
}

func TestS3MultipartRequestCanceled(t *testing.T) {
	b, f, _ := newRemote(t)
	w, err := b.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	_, err = w.(*S3Store).prepareParts(ctx, "cancel.bin", cancelPartReader{strings.NewReader("data"), cancel}, 4)
	if err != context.Canceled {
		t.Fatal(err)
	}
	f.Mu.Lock()
	defer f.Mu.Unlock()
	if f.Aborted != 1 || f.Completed != 0 || len(f.Uploads) != 0 {
		t.Fatal("取消后未清理未完成分片")
	}
}

func TestS3Multipart(t *testing.T) {
	b, f, _ := newRemote(t)
	w, err := b.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	r := w.(*S3Store)
	if !r.supportsMultipart() {
		t.Fatal("条件合并探测失败", f.Started, f.Completed, f.Aborted)
	}
	data := strings.Repeat("a", int(partSize)) + strings.Repeat("b", int(partSize)) + "end"
	upload := func(name, rev string) (string, error) {
		_, next, e := r.UploadConditional("", name, strings.NewReader(data), false, rev, rev == "")
		return next, e
	}
	before := f.Completed
	rev, err := upload("a.bin", "")
	if err != nil || f.Completed != before+1 || string(f.Objects["folio/1/a.bin"].Data) != data {
		t.Fatal(err, f.Completed)
	}
	if _, err = upload("a.bin", ""); !isCode(err, "target_exists") {
		t.Fatal(err)
	}
	if _, err = upload("a.bin", rev); err != nil {
		t.Fatal(err)
	}
	f.FailPart = 2
	if _, err = upload("b.bin", ""); err == nil {
		t.Fatal("分片失败仍提交")
	}
	f.Mu.Lock()
	defer f.Mu.Unlock()
	if _, ok := f.Objects["folio/1/b.bin"]; ok || len(f.Uploads) != 0 {
		t.Fatal("分片未取消")
	}
}

func TestS3MultipartConditions(t *testing.T) {
	b, f, _ := newRemote(t)
	w, err := b.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	r := w.(*S3Store)
	f.IgnoreComplete = true
	if r.supportsMultipart() {
		t.Fatal("接受忽略条件的服务")
	}
	if _, err = r.Upload("", "fallback.bin", strings.NewReader(strings.Repeat("x", int(2*partSize))), false); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(f.Objects["folio/1/fallback.bin"].ETag, "-") {
		t.Fatal("未退回单次写入")
	}
	f.IgnoreComplete = false
	u, err := r.prepareParts(t.Context(), "x", strings.NewReader("abc"), 3)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = r.Write("x", "new", "", true); err != nil {
		t.Fatal(err)
	}
	_, err = u.complete("")
	code(t, err, "target_exists")
	u.abort()
	if string(f.Objects["folio/1/x"].Data) != "new" {
		t.Fatal("合并覆盖并发创建的文件")
	}
	u, err = r.prepareParts(t.Context(), "y", strings.NewReader("abc"), 3)
	if err != nil {
		t.Fatal(err)
	}
	f.LostComplete = true
	before := f.Completed
	_, err = u.complete("")
	code(t, err, "durability_uncertain")
	u.abort()
	if f.Completed != before+1 || string(f.Objects["folio/1/y"].Data) != "abc" {
		t.Fatal("丢失合并结果")
	}
}

func TestS3ImportShared(t *testing.T) {
	b, fake, _ := newRemote(t)
	a, err := b.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	w, err := b.OpenUser(2)
	if err != nil {
		t.Fatal(err)
	}
	src, dst := a.(*S3Store), w.(*S3Store)
	if _, err = src.Write("a.md", "original", "", true); err != nil {
		t.Fatal(err)
	}
	files := []BundleFile{{Path: "a.md"}, {Path: "b.txt"}}
	move := func(string, []byte) ([]byte, error) { return []byte("updated"), nil }
	check := func(want string) {
		t.Helper()
		_, err := dst.ImportSharedContext(t.Context(), "dir", src, "", files, true, move, t.Context().Err)
		code(t, err, want)
		fake.Mu.Lock()
		defer fake.Mu.Unlock()
		for key := range fake.Objects {
			if strings.HasPrefix(key, "folio/2/.folio/staging/") || strings.HasPrefix(key, "folio/2/dir/") {
				t.Fatal(key)
			}
		}
	}
	check("not_found")
	if _, err = src.Write("b.txt", "b", "", true); err != nil {
		t.Fatal(err)
	}
	dst.SetQuota(func() (int64, error) { return 7, nil })
	check("quota_exceeded")
	dst.SetQuota(func() (int64, error) { return 8, nil })
	if _, err = dst.ImportSharedContext(t.Context(), "dir", src, "", files, true, move, t.Context().Err); err != nil {
		t.Fatal(err)
	}
	if got, err := dst.EntryRevision("dir/a.md"); err != nil || got.Revision != digest([]byte("updated")) {
		t.Fatal(got, err)
	}
}

func TestS3QuotaReconciliation(t *testing.T) {
	for _, exclusive := range []bool{false, true} {
		t.Run(fmt.Sprint(exclusive), func(t *testing.T) {
			b, f, _ := newRemote(t)
			b.opts.ExclusiveWriter = exclusive
			store, err := b.OpenUser(1)
			if err != nil {
				t.Fatal(err)
			}
			r := store.(*S3Store)
			var limit int64 = 10
			var index int64
			r.SetQuota(func() (int64, error) { return limit, nil })
			r.SetIndexUsage(func() (int64, error) { return index, nil })
			rev, err := r.Write("a.md", "1234", "", true)
			if err != nil {
				t.Fatal(err)
			}
			pages := f.Pages
			rev, err = r.Write("a.md", "123456", rev, false)
			if err != nil {
				t.Fatal(err)
			}
			if exclusive && f.Pages-pages != 1 {
				t.Fatal("连续保存全量扫描", f.Pages-pages)
			}
			index = 4
			_, err = r.Write("b.md", "b", "", true)
			code(t, err, "quota_exceeded")
			index = 0
			limit = 6
			_, err = r.Write("b.md", "b", "", true)
			code(t, err, "quota_exceeded")
			rev, err = r.Write("a.md", "12", rev, false)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = r.Write("b.md", "1234", "", true); err != nil {
				t.Fatal(err)
			}
			rec, err := r.Trash("a.md", rev)
			if err != nil {
				t.Fatal(err)
			}
			_, err = r.Write("c.md", "c", "", true)
			code(t, err, "quota_exceeded")
			if err = r.Purge(rec.ID); err != nil {
				t.Fatal(err)
			}
			if _, err = r.Write("c.md", "c", "", true); err != nil {
				t.Fatal(err)
			}
			f.Mu.Lock()
			f.Objects["folio/1/external"] = f.Objects["folio/1/b.md"]
			f.Mu.Unlock()
			if exclusive {
				r.measured = time.Now().Add(-2 * time.Minute)
			}
			_, err = r.Write("d.md", "d", "", true)
			code(t, err, "quota_exceeded")
		})
	}
}
