package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"folio/internal/s3test"
	_ "modernc.org/sqlite"
)

func historyDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "app.db"))
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { db.Close() })
	return db
}

func historyLocal(t *testing.T) (*Store, string) {
	t.Helper()
	dir := t.TempDir()
	backend, err := NewLocal(dir, t.TempDir(), historyDB(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { backend.Close() })
	s, err := backend.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s.(*Store), filepath.Join(dir, "1")
}

func historyWrite(t *testing.T, s Workspace, path, text, rev string, source ...HistorySource) string {
	t.Helper()
	next, err := s.Write(path, text, rev, rev == "", source...)
	if err != nil {
		t.Fatal(err)
	}
	return next
}

func historyList(t *testing.T, s Workspace, path string, want int) []HistoryEntry {
	t.Helper()
	rows, total, err := s.HistoryList(path, 0, 50)
	if err != nil || total != want || len(rows) != want {
		t.Fatalf("历史数量 %d/%d，期望 %d：%v", len(rows), total, want, err)
	}
	return rows
}

func TestHistoryAutoSlidingWindowAndEviction(t *testing.T) {
	s, root := historyLocal(t)
	now := time.Now()
	s.history.now = func() time.Time { return now }
	const name = "版本.csv"
	rev := historyWrite(t, s, name, "", "")
	a := historyWrite(t, s, name, "首版\r\n", rev, HistoryAuto)
	now = now.Add(9 * time.Minute)
	b := historyWrite(t, s, name, "二版\n", a, HistoryAuto)
	now = now.Add(9 * time.Minute)
	c := historyWrite(t, s, name, "第三版\r", b, HistoryAuto)
	first := historyList(t, s, name, 1)[0]
	old, err := s.ReadHistory(name, first.ID)
	if err != nil || old.Content != "" || old.Revision != rev || first.AuthorID != 1 || first.Source != HistoryAuto {
		t.Fatalf("未保留合并起点：%+v %v", old, err)
	}
	now = now.Add(10 * time.Minute)
	d := historyWrite(t, s, name, "新窗口", c, HistoryAuto)
	page, total, err := s.HistoryList(name, 1, 1)
	if err != nil || total != 2 || len(page) != 1 || page[0].ID != first.ID {
		t.Fatalf("分页错误：%+v %d %v", page, total, err)
	}
	d = historyWrite(t, s, name, "手动", d, HistoryManual)
	d = historyWrite(t, s, name, "自动", d, HistoryAuto)
	rows := historyList(t, s, name, 4)
	if rows[0].Source != HistoryAuto || rows[1].Source != HistoryManual || rows[2].Revision != c {
		t.Fatal(rows)
	}
	for i := range 50 {
		d = historyWrite(t, s, name, fmt.Sprintf("内容 %d", i), d, HistoryManual)
	}
	historyList(t, s, name, 50)
	if _, err := s.ReadHistory(name, first.ID); !isCode(err, "history_not_found") {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, historyPrefix, first.ID)); !os.IsNotExist(err) {
		t.Fatalf("最旧载荷未删除：%v", err)
	}
	breakdown, err := s.StorageDetails(context.Background())
	if err != nil || breakdown.Categories[len(breakdown.Categories)-1].Bytes == 0 || breakdown.Used != int64(len("内容 49")) {
		t.Fatal(breakdown, err)
	}
}

func TestHistoryLocalAndS3Lifecycle(t *testing.T) {
	for _, backend := range []string{"local", "s3"} {
		t.Run(backend, func(t *testing.T) {
			var s Workspace
			var failSnapshot func(bool)
			var exists func(string) bool
			if backend == "local" {
				local, dir := historyLocal(t)
				s = local
				original := local.history.put
				failSnapshot = func(fail bool) {
					local.history.put = original
					if fail {
						local.history.put = func(string, []byte) error { return errors.New("模拟载荷写入失败") }
					}
				}
				exists = func(id string) bool { _, err := os.Stat(filepath.Join(dir, historyPrefix, id)); return err == nil }
			} else {
				fake := &s3test.Server{Objects: map[string]s3test.Object{}}
				server := httptest.NewServer(fake)
				defer server.Close()
				b, err := NewS3(context.Background(), S3Options{Bucket: "bucket", Endpoint: server.URL, PathStyle: true, AccessKey: "test", SecretKey: "test"})
				if err == nil {
					err = b.Activate(historyDB(t))
				}
				if err == nil {
					s, err = b.OpenUser(1)
				}
				if err != nil {
					t.Fatal(err)
				}
				failSnapshot = func(fail bool) {
					fake.Mu.Lock()
					defer fake.Mu.Unlock()
					fake.FailPut = ""
					if fail {
						fake.FailPut = historyPrefix
					}
				}
				exists = func(id string) bool {
					fake.Mu.Lock()
					defer fake.Mu.Unlock()
					_, ok := fake.Objects["1/"+historyPrefix+id]
					return ok
				}
			}
			if err := s.Mkdir("目录%"); err != nil {
				t.Fatal(err)
			}
			const path, moved, original = "目录%/稿件.txt", "移后/稿件.txt", "\ufefffirst\r\n第二行\r"
			old := historyWrite(t, s, path, original, "")
			failSnapshot(true)
			if _, err := s.Write(path, "不能写入", old, false); !isCode(err, "history_unavailable") {
				t.Fatal(err)
			}
			if disk, err := s.Read(path); err != nil || disk.Content != original {
				t.Fatal(disk, err)
			}
			historyList(t, s, path, 0)
			failSnapshot(false)
			_, next, err := s.UploadConditional("目录%", "稿件.txt", strings.NewReader("上传正文\n"), false, old, false)
			if err != nil {
				t.Fatal(err)
			}
			initial := historyList(t, s, path, 1)[0]
			if initial.Source != HistoryAPI || !exists(initial.ID) {
				t.Fatal(initial)
			}
			dirRev, err := s.EntryRevision("目录%")
			if err != nil {
				t.Fatal(err)
			}
			if err = s.Move("目录%", "移后", dirRev.Revision); err != nil {
				t.Fatal(err)
			}
			snapshot, err := s.ReadHistory(moved, initial.ID)
			if err != nil || snapshot.Content != original || snapshot.FileID != initial.FileID || snapshot.Path != moved {
				t.Fatal(snapshot, err)
			}
			if _, err = s.RestoreHistory(moved, initial.ID, old); !isCode(err, "revision_conflict") {
				t.Fatal(err)
			}
			restored, err := s.RestoreHistory(moved, initial.ID, next)
			if err != nil || restored != old {
				t.Fatal(restored, err)
			}
			rows := historyList(t, s, moved, 2)
			if rows[0].Source != HistoryRestore || rows[0].Revision != next {
				t.Fatal(rows)
			}
			rec, err := s.Trash(moved, restored)
			if err != nil {
				t.Fatal(err)
			}
			occupant := historyWrite(t, s, moved, "其他文件", "")
			historyList(t, s, moved, 0)
			if _, err = s.Restore(rec.ID); !isCode(err, "target_exists") {
				t.Fatal(err)
			}
			other, err := s.Trash(moved, occupant)
			if err != nil {
				t.Fatal(err)
			}
			if err = s.Purge(other.ID); err != nil || !exists(initial.ID) {
				t.Fatal("同名回收记录的历史被清理", err)
			}
			if actual, err := s.Restore(rec.ID); err != nil || actual != moved {
				t.Fatal(actual, err)
			}
			historyList(t, s, moved, 2)
			rec, err = s.Trash(moved, old)
			if err != nil {
				t.Fatal(err)
			}
			if err = s.Purge(rec.ID); err != nil || exists(initial.ID) || exists(rows[0].ID) {
				t.Fatal("永久删除未清理历史载荷", err)
			}
		})
	}
}

func TestHistoryReconcilesInterruptedPublish(t *testing.T) {
	s, root := historyLocal(t)
	const name = "原名.txt"
	old := historyWrite(t, s, name, "原文\r\n", "")
	current := digest([]byte("新版\n"))
	// 模拟载荷已落盘但正文未发布；失败写入不能出现在历史中。
	if _, err := s.history.stage(name, []byte("原文\r\n"), old, current, HistoryAPI); err != nil {
		t.Fatal(err)
	}
	historyList(t, s, name, 0)
	// 模拟正文发布后、SQLite 确认前退出。后续读取必须恢复这个快照。
	action, err := s.history.stage(name, []byte("原文\r\n"), old, current, HistoryAPI)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(root, name), []byte("新版\n"), 0600); err != nil {
		t.Fatal(err)
	}
	rows := historyList(t, s, name, 1)
	if rows[0].ID != action.version {
		t.Fatal(rows)
	}
	if action, err = s.history.relocate("move", name, "新名.txt"); err != nil || action == nil {
		t.Fatal(action, err)
	}
	if err = os.Rename(filepath.Join(root, name), filepath.Join(root, "新名.txt")); err != nil {
		t.Fatal(err)
	}
	moved := historyList(t, s, "新名.txt", 1)
	if moved[0].ID != rows[0].ID || moved[0].FileID != rows[0].FileID {
		t.Fatal(moved)
	}
}
