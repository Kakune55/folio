package storage

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"image"
	"io"
	"path"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
)

func (r *S3Store) stat(ctx context.Context, name string, limit int64) (s3Object, error) {
	info, err := r.backend.client.StatObject(ctx, r.backend.opts.Bucket, r.prefix+name, minio.StatObjectOptions{})
	if err != nil {
		return s3Object{}, s3Error(err, false, false)
	}
	if info.Size > limit {
		return s3Object{}, fail("too_large")
	}
	if info.ETag == "" || info.Size < 0 {
		return s3Object{}, fail("storage_unavailable")
	}
	return s3Object{name, quotedETag(info.ETag), info.Size, info.LastModified}, nil
}

// 始终按 HEAD 捕获的版本取数。兼容服务忽略 Range 时不能把文件开头当成指定片段。
func (r *S3Store) openPart(ctx context.Context, o s3Object, offset, size int64) (io.ReadCloser, error) {
	if offset < 0 || size < 0 || offset > o.Size || size > o.Size-offset {
		return nil, fail("file_changed")
	}
	opts := minio.GetObjectOptions{Checksum: true}
	if o.ETag == "" || opts.SetMatchETag(strings.Trim(o.ETag, `"`)) != nil {
		return nil, fail("storage_unavailable")
	}
	want := ""
	if size != o.Size {
		if size == 0 || opts.SetRange(offset, offset+size-1) != nil {
			return nil, fail("file_changed")
		}
		want = fmt.Sprintf("bytes %d-%d/%d", offset, offset+size-1, o.Size)
	}
	core := minio.Core{Client: r.backend.client}
	body, info, header, err := core.GetObject(ctx, r.backend.opts.Bucket, r.prefix+o.Name, opts)
	if err != nil {
		return nil, s3Error(err, false, false)
	}
	if quotedETag(info.ETag) != o.ETag || info.Size != size || header.Get("Content-Range") != want {
		body.Close()
		return nil, fail("file_changed")
	}
	return body, nil
}

// Transfer 仅用于 HTTP 传输，不以对象 ETag 冒充应用层正文摘要。
type Transfer struct {
	Metadata *Metadata
	Open     func(offset, size int64) (io.ReadCloser, error)
	release  func() error
}

func (t *Transfer) Close() error {
	if t.release != nil {
		return t.release()
	}
	return nil
}

func (r *S3Store) capture(ctx context.Context, key string, limit int64) (s3Object, Limits, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.ready(); err != nil {
		return s3Object{}, Limits{}, err
	}
	o, err := r.stat(ctx, key, min(limit, r.limits.Attachment))
	return o, r.limits, err
}
func objectMetadata(name string, o s3Object) *Metadata {
	return &Metadata{Path: name, Size: o.Size, Mtime: o.Modified.UTC().Format(time.RFC3339Nano), Viewer: "binary", MediaType: "application/octet-stream"}
}
func (r *S3Store) classifyHeader(ctx context.Context, o s3Object, l Limits, header []byte, m *Metadata) error {
	if !canSniffPreview(strings.ToLower(path.Ext(m.Path))) {
		return nil
	}
	if bytes.HasPrefix(header, []byte("%PDF-")) && o.Size <= l.PDF {
		m.Viewer = "pdf"
		m.MediaType = "application/pdf"
		return nil
	}
	if media := imageType(header); media != "" && o.Size <= l.Image {
		cfg, _, decodeErr := image.DecodeConfig(bytes.NewReader(header))
		if decodeErr != nil && int64(len(header)) < o.Size {
			body, err := r.openPart(ctx, o, 0, o.Size)
			if err != nil {
				return err
			}
			cfg, _, decodeErr = image.DecodeConfig(io.LimitReader(body, o.Size))
			body.Close()
		}
		if decodeErr == nil && cfg.Width > 0 && cfg.Height > 0 && int64(cfg.Width) <= l.ImagePixels/int64(cfg.Height) {
			m.Viewer = "image"
			m.MediaType = media
		}
	}
	return nil
}
func (r *S3Store) describe(ctx context.Context, name string, preview, metadata bool, limit int64) (*Transfer, error) {
	if err := ValidPath(name, false); err != nil {
		return nil, err
	}
	lookup, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	o, l, err := r.capture(lookup, name, limit)
	if err != nil {
		return nil, err
	}
	m := objectMetadata(name, o)
	t := &Transfer{Metadata: m, Open: func(off, n int64) (io.ReadCloser, error) { return r.openPart(ctx, o, off, n) }}
	if !preview && !metadata {
		return t, nil
	}
	ext := strings.ToLower(path.Ext(name))
	var header []byte
	if canSniffPreview(ext) && o.Size > 0 && o.Size <= max(l.Image, l.PDF) {
		header, err = r.readPart(lookup, o, min(512, o.Size))
		if err != nil {
			return nil, err
		}
		if err = r.classifyHeader(lookup, o, l, header, m); err != nil {
			return nil, err
		}
		if m.Viewer != "binary" {
			return t, nil
		}
	}
	if preview {
		return nil, fail("preview_unavailable")
	}
	if o.Size <= l.Text {
		probe := &textProbe{}
		probe.Write(header)
		if remaining := o.Size - int64(len(header)); remaining > 0 && !probe.invalid {
			body, e := r.openPart(lookup, o, int64(len(header)), remaining)
			if e != nil {
				return nil, e
			}
			defer body.Close()
			n, e := io.Copy(probe, io.LimitReader(body, remaining+1))
			if e != nil {
				return nil, s3Error(e, false, false)
			}
			if n != remaining {
				return nil, fail("file_changed")
			}
		}
		if probe.valid() {
			setTextMetadata(m, ext)
		}
	}
	return t, nil
}

func (r *S3Store) OpenTransfer(ctx context.Context, name string, preview bool) (*Transfer, error) {
	return r.describe(ctx, name, preview, false, 1<<63-1)
}
func (r *S3Store) MetadataContext(ctx context.Context, name string) (*Metadata, error) {
	t, err := r.describe(ctx, name, false, true, 1<<63-1)
	if err != nil {
		return nil, err
	}
	return t.Metadata, nil
}
func (r *S3Store) Metadata(name string) (*Metadata, error) {
	return r.MetadataContext(context.Background(), name)
}

func (r *S3Store) readPart(ctx context.Context, o s3Object, n int64) ([]byte, error) {
	body, err := r.openPart(ctx, o, 0, n)
	if err != nil {
		return nil, err
	}
	defer body.Close()
	b := bytes.NewBuffer(make([]byte, 0, n))
	// 读到 EOF，触发 SDK 对完整对象的校验；固定容量避免 ReadAll 反复扩容。
	count, err := io.Copy(struct{ io.Writer }{b}, io.LimitReader(body, n+1))
	if err != nil {
		return nil, s3Error(err, false, false)
	}
	if count != n {
		return nil, fail("file_changed")
	}
	return b.Bytes(), nil
}

func (r *S3Store) hashObject(ctx context.Context, o s3Object) (string, error) {
	body, err := r.openPart(ctx, o, 0, o.Size)
	if err != nil {
		return "", err
	}
	defer body.Close()
	hash, err := streamDigest(io.Discard, body, o.Size)
	if err != nil && !isCode(err, "file_changed") {
		return "", s3Error(err, false, false)
	}
	return hash, err
}

// 必须读到 EOF，短读、超长或 SDK 校验失败均不能发布候选。
func streamDigest(dst io.Writer, src io.Reader, size int64) (string, error) {
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(dst, h), io.LimitReader(src, size+1))
	if err != nil {
		return "", err
	}
	if n != size {
		return "", fail("file_changed")
	}
	return "sha256:" + hex.EncodeToString(h.Sum(nil)), nil
}
