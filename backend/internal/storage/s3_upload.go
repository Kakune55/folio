package storage

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"log"
	"os"
	"strings"
)

// 暂存只持有私有文件描述符。支持删除已打开文件的平台即刻移除目录项。
func spool(slots chan struct{}) (*os.File, func(), error) {
	select {
	case slots <- struct{}{}:
	default:
		return nil, nil, fail("operation_in_progress")
	}
	f, err := os.CreateTemp("", "folio-s3-*")
	if err != nil {
		<-slots
		return nil, nil, fail("storage_unavailable")
	}
	linked := os.Remove(f.Name()) != nil
	return f, func() {
		f.Close()
		if linked {
			if err := os.Remove(f.Name()); err != nil {
				log.Printf("清理 S3 暂存文件失败：%v", err)
			}
		}
		<-slots
	}, nil
}

func (r *S3Store) UploadConditional(dir, name string, reader io.Reader, imageOnly bool, revision string, create bool) (*Metadata, string, error) {
	return r.UploadConditionalContext(context.Background(), dir, name, reader, imageOnly, revision, create)
}
func (r *S3Store) UploadConditionalContext(ctx context.Context, dir, name string, reader io.Reader, imageOnly bool, revision string, create bool) (*Metadata, string, error) {
	if err := ctx.Err(); err != nil {
		return nil, "", err
	}
	if ValidPath(dir, true) != nil || strings.Contains(name, "/") || ValidPath(name, false) != nil {
		return nil, "", fail("path_invalid")
	}
	full := name
	if dir != "" {
		full = dir + "/" + name
	}
	if err := ValidPath(full, false); err != nil {
		return nil, "", err
	}
	if !create && revision == "" {
		return nil, "", fail("precondition_required")
	}
	r.mu.Lock()
	limits := r.limits
	r.uploading++
	r.mu.Unlock()
	defer func() { r.mu.Lock(); r.uploading--; r.mu.Unlock() }()
	f, cleanup, err := spool(r.backend.uploads)
	if err != nil {
		return nil, "", err
	}
	defer cleanup()
	buffered := bufio.NewReader(reader)
	header, err := buffered.Peek(512)
	if err != nil && err != io.EOF {
		return nil, "", err
	}
	limit := attachmentLimit(name, header, limits)
	sum := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, sum), io.LimitReader(buffered, limit+1))
	if err != nil {
		return nil, "", err
	}
	if n > limit {
		return nil, "", fail("too_large")
	}
	if _, err = f.Seek(0, io.SeekStart); err != nil {
		return nil, "", err
	}
	m, err := fileMetadata(f, full, limits)
	if err != nil {
		return nil, "", err
	}
	if imageOnly && m.Viewer != "image" {
		return nil, "", fail("preview_unavailable")
	}
	publish := func(expected string) (string, error) {
		return r.putReader(full, io.NewSectionReader(f, 0, n), n, expected)
	}
	if err = ctx.Err(); err != nil {
		return nil, "", err
	}
	if n >= 2*partSize && r.supportsMultipart() {
		upload, e := r.prepareParts(ctx, full, f, n)
		if e != nil {
			return nil, "", e
		}
		defer upload.abort()
		publish = upload.complete
	}
	// 接收和验证期间允许保存其他文件；提交前重新检查配置、版本、配额和恢复状态。
	r.mu.Lock()
	defer r.mu.Unlock()
	if err = ctx.Err(); err != nil {
		return nil, "", err
	}
	if limits != r.limits {
		return nil, "", fail("operation_in_progress")
	}
	if err = r.historyReady(); err != nil {
		return nil, "", err
	}
	rev, err := r.commit(full, func(expected string) (string, error) {
		if err := ctx.Err(); err != nil {
			return "", err
		}
		return publish(expected)
	}, n, "sha256:"+hex.EncodeToString(sum.Sum(nil)), revision, create, HistoryAPI)
	return m, rev, err
}
