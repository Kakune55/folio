package storage

import (
	"bytes"
	"fmt"
	"io"
	"strings"
	"testing"
	"time"

	"folio/internal/s3test"
)

func TestS3UTF8AcrossChunks(t *testing.T) {
	for _, s := range []string{"", "甲😀z\uFFFD", "\xe0\x80\x80", "\xf0\x9f", "a\x00b", "a\x80", "\xe4x", "汉字\xfe", "\xed\xa0\x80"} {
		for step := 1; step <= len(s)+1; step++ {
			v := &textProbe{}
			for i := 0; i < len(s); i += step {
				v.Write([]byte(s[i:min(len(s), i+step)]))
			}
			if v.valid() != (textBytes([]byte(s)) == nil) {
				t.Fatalf("校验结果不一致 %q step=%d", s, step)
			}
		}
	}
}
func TestS3VerifiedSpoolLifetime(t *testing.T) {
	b, _, _ := newRemote(t)
	store, err := b.OpenUser(1)
	if err != nil {
		t.Fatal(err)
	}
	data := strings.Repeat("a", memorySnapshotLimit-1) + "😀"
	if _, err = store.Write("test.md", data, "", true); err != nil {
		t.Fatal(err)
	}
	w := store.(*S3Store)
	m, rev, err := w.DownloadInfo(t.Context(), "test.md", int64(len(data)))
	if err != nil || m.Viewer != "markdown" || len(b.downloads) != 0 {
		t.Fatal(m, err)
	}
	d, _, err := w.ReadDownload("test.md", false, int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if len(b.downloads) != 1 || len(b.uploads) != 0 || d.Revision != rev {
		t.Fatal("未隔离暂存名额或版本错误")
	}
	if _, err = w.Write("test.md", "replacement", rev, false); err != nil {
		t.Fatal(err)
	}
	tail := make([]byte, 4)
	if _, err = d.ReadAt(tail, memorySnapshotLimit-1); err != nil || !bytes.Equal(tail, []byte("😀")) {
		t.Fatal("已校验下载混入新版本", err)
	}
	d.Close()
	if len(b.downloads) != 0 {
		t.Fatal("下载名额泄漏")
	}
	if _, err = io.ReadFull(d, tail); err == nil {
		t.Fatal("关闭后仍可读取暂存文件")
	}
}

// 对象和模拟服务在计时前创建，接收端丢弃数据，测量完整校验和暂存路径的分配量。
func BenchmarkS3VerifiedDownload(b *testing.B) {
	for _, size := range []int{5, 32} {
		b.Run(fmt.Sprintf("%dMiB", size), func(b *testing.B) {
			backend, fake, _ := newRemote(b)
			defer backend.Close()
			store, err := backend.OpenUser(1)
			if err != nil {
				b.Fatal(err)
			}
			n := int64(size) << 20
			fake.Mu.Lock()
			fake.Objects["folio/1/data.bin"] = s3test.Object{Data: make([]byte, n), ETag: `"fixed"`, Mtime: time.Now()}
			fake.Mu.Unlock()
			b.ReportAllocs()
			b.SetBytes(n)
			for b.Loop() {
				file, _, err := store.ReadDownload("data.bin", false, n)
				if err != nil {
					b.Fatal(err)
				}
				copied, err := io.Copy(io.Discard, file)
				file.Close()
				if err != nil || copied != n {
					b.Fatal(copied, err)
				}
			}
		})
	}
}
