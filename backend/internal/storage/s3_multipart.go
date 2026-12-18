package storage

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"log"
	"strings"
	"sync"
	"time"

	"github.com/minio/minio-go/v7"
)

const partSize int64 = 8 << 20

type multipartUpload struct {
	core            minio.Core
	bucket, key, id string
	parts           []minio.CompletePart
}

func (u *multipartUpload) abort() {
	if u.id == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := u.core.AbortMultipartUpload(ctx, u.bucket, u.key, u.id); err != nil && minio.ToErrorResponse(err).Code != "NoSuchUpload" {
		log.Print("S3 未完成分片清理失败，请检查存储桶的未完成上传生命周期规则")
	}
}

func (u *multipartUpload) complete(expected string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	var opts minio.PutObjectOptions
	if expected == "" {
		opts.SetMatchETagExcept("*")
	} else {
		opts.SetMatchETag(strings.Trim(expected, `"`))
	}
	// 只调用一次条件合并；响应中断时不能改用普通 PUT。
	info, err := u.core.CompleteMultipartUpload(ctx, u.bucket, u.key, u.id, u.parts, opts)
	if err != nil {
		return "", s3Error(err, expected == "", true)
	}
	if info.ETag == "" {
		return "", fail("durability_uncertain")
	}
	u.id = ""
	return quotedETag(info.ETag), nil
}

func (r *S3Store) prepareParts(parent context.Context, name string, data io.ReaderAt, size int64) (*multipartUpload, error) {
	u := &multipartUpload{core: minio.Core{Client: r.backend.client}, bucket: r.backend.opts.Bucket, key: r.prefix + name, parts: make([]minio.CompletePart, (size+partSize-1)/partSize)}
	ctx, cancel := context.WithTimeout(parent, time.Minute)
	id, err := u.core.NewMultipartUpload(ctx, u.bucket, u.key, minio.PutObjectOptions{})
	cancel()
	if err != nil {
		return nil, s3Error(err, false, false)
	}
	if id == "" {
		return nil, fail("storage_unavailable")
	}
	u.id = id
	ctx, cancel = context.WithCancel(parent)
	defer cancel()
	var wg sync.WaitGroup
	var once sync.Once
	var first error
	for worker := 0; worker < min(3, len(u.parts)); worker++ {
		wg.Go(func() {
			for i := worker; i < len(u.parts) && ctx.Err() == nil; i += 3 {
				off := int64(i) * partSize
				n := min(partSize, size-off)
				if err := u.send(ctx, i, io.NewSectionReader(data, off, n)); err != nil {
					once.Do(func() { first = err; cancel() })
					return
				}
			}
		})
	}
	wg.Wait()
	if parent.Err() != nil {
		first = parent.Err()
	}
	if first != nil {
		u.abort()
		return nil, first
	}
	return u, nil
}

func (u *multipartUpload) send(ctx context.Context, i int, part *io.SectionReader) error {
	h := sha256.New()
	if n, err := io.Copy(h, part); err != nil || n != part.Size() {
		return fail("storage_unavailable")
	}
	if _, err := part.Seek(0, io.SeekStart); err != nil {
		return fail("storage_unavailable")
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	p, err := u.core.PutObjectPart(ctx, u.bucket, u.key, u.id, i+1, part, part.Size(), minio.PutObjectPartOptions{DisableContentSha256: true, Sha256Hex: hex.EncodeToString(h.Sum(nil))})
	if err != nil {
		return s3Error(err, false, false)
	}
	if p.ETag == "" {
		return fail("storage_unavailable")
	}
	u.parts[i] = minio.CompletePart{PartNumber: i + 1, ETag: p.ETag}
	return nil
}

func (r *S3Store) supportsMultipart() bool {
	r.multipartProbe.Do(func() {
		r.multipartOK = r.probeMultipart()
		if !r.multipartOK {
			log.Print("S3 条件分片合并探测未通过，附件使用单次条件写入")
		}
	})
	return r.multipartOK
}

func (r *S3Store) probeMultipart() bool {
	name := ".folio/probe-" + nonce()
	defer func() {
		if o, e := r.head(name, 100); e == nil {
			_ = r.del(name, o.ETag)
		}
	}()
	try := func(value, expected string) (string, error) {
		u, e := r.prepareParts(context.Background(), name, strings.NewReader(value), int64(len(value)))
		if e != nil {
			return "", e
		}
		defer u.abort()
		return u.complete(expected)
	}
	tag, err := try("probe", "")
	if err != nil {
		return false
	}
	if _, e := try("bad", ""); !isCode(e, "target_exists") {
		return false
	}
	if _, e := try("bad", `"stale"`); !isCode(e, "revision_conflict") {
		return false
	}
	if _, e := try("confirmed", tag); e != nil {
		return false
	}
	data, _, err := r.get(name, 100)
	return err == nil && string(data) == "confirmed"
}
