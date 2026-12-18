package storage

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestS3MigrationDetectsMissingObjectAndRetries(t *testing.T) {
	b, f, _ := newRemote(t)
	local := t.TempDir()
	source, err := OpenManaged(local, 1)
	if err != nil {
		t.Fatal(err)
	}
	payload := bytes.Repeat([]byte{0, 1, 2, 3, 255}, 1<<18)
	if _, err = source.Upload("", "data.bin", bytes.NewReader(payload), false); err != nil {
		t.Fatal(err)
	}
	source.Close()
	removed := false
	err = b.ImportLocalUserProgress(local, 1, func(p TransferProgress) {
		if p.Stage == "复制" && p.Done == p.Total {
			f.Mu.Lock()
			delete(f.Objects, "folio/1/data.bin")
			f.Mu.Unlock()
			removed = true
		}
	})
	if !removed || err == nil || !strings.Contains(err.Error(), "缺少对象") {
		t.Fatal("未识别缺失对象", err)
	}
	if _, err = b.OpenUser(1); err == nil {
		t.Fatal("允许使用半份数据")
	}
	if err = b.ImportLocalUser(local, 1); err != nil {
		t.Fatal(err)
	}
	target := t.TempDir()
	if err = b.ExportLocalUser(target, 1, nil); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(filepath.Join(target, "1", "data.bin"))
	if err != nil || !bytes.Equal(got, payload) {
		t.Fatal("二进制文件往返不一致", err)
	}
}

func TestS3ExportRejectsIncompleteStream(t *testing.T) {
	dir := t.TempDir()
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	for _, value := range []string{"short", "too long"} {
		_, err = writeTransferStream(root, "file", strings.NewReader(value), 6)
		code(t, err, "file_changed")
		entries, err := os.ReadDir(dir)
		if err != nil || len(entries) != 0 {
			t.Fatal("错误发布或暂存残留", entries, err)
		}
	}
}
