package storage

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"time"

	"github.com/minio/minio-go/v7"
)

// CopyObject 的源版本条件与目标禁止覆盖条件缺一不可。Core 直接签名这两个请求头。
func (r *S3Store) copyObject(source, target, tag string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	core := minio.Core{Client: r.backend.client}
	bucket := r.backend.opts.Bucket
	info, err := core.CopyObject(ctx, bucket, r.prefix+source, bucket, r.prefix+target, map[string]string{"X-Amz-Copy-Source-If-Match": tag, "If-None-Match": "*"}, minio.CopySrcOptions{}, minio.PutObjectOptions{})
	if err != nil {
		return s3Error(err, false, true)
	}
	// S3 也可能在 200 响应正文中返回错误。
	if info.ETag == "" {
		return fail("durability_uncertain")
	}
	return nil
}

// 兼容存储可能只在普通 PUT 上实现条件请求。仅用专用探针判断，业务请求失败时绝不重发。
func (r *S3Store) probeCopy(source, tag string) bool {
	target := ".folio/probe-" + nonce()
	defer func() {
		if o, err := r.head(target, 100); err == nil {
			_ = r.del(target, o.ETag)
		}
	}()
	if !isCode(r.copyObject(source, target, `"stale"`), "revision_conflict") {
		return false
	}
	if r.copyObject(source, target, tag) != nil {
		return false
	}
	if !isCode(r.copyObject(source, target, tag), "revision_conflict") {
		return false
	}
	data, _, err := r.get(target, 100)
	return err == nil && string(data) == "confirmed"
}

func (r *S3Store) copyItem(item s3Item, source s3Object) error {
	if r.serverCopy {
		return r.copyObject(item.Source, item.Target, item.SourceETag)
	}
	// 不支持双条件复制时先校验完整暂存件，再用仅创建 PUT。不能直接用字节切片缓存大文件。
	f, cleanup, err := r.backend.spool()
	if err != nil {
		return err
	}
	defer cleanup()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	body, err := r.openPart(ctx, source, 0, source.Size)
	if err != nil {
		return err
	}
	defer body.Close()
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(body, source.Size+1))
	if err != nil {
		return fail("storage_unavailable")
	}
	if n != source.Size || "sha256:"+hex.EncodeToString(h.Sum(nil)) != item.Hash {
		return fail("file_changed")
	}
	_, err = r.putReader(item.Target, io.NewSectionReader(f, 0, n), n, "")
	return err
}

func (r *S3Store) objectDigest(o s3Object) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	return r.hashObject(ctx, o)
}
func (r *S3Store) verifyObject(o s3Object, expected string) error {
	hash, err := r.objectDigest(o)
	if err != nil {
		return err
	}
	if hash != expected {
		return fail("revision_conflict")
	}
	return nil
}
