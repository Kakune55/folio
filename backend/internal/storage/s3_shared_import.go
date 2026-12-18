package storage

import (
	"bytes"
	"context"
	"errors"
	"io"
	"path"
	"strconv"
)

// ImportSharedContext 只接收授权清单。读取来源期间不持有接收方锁，允许转存自己的分享。
func (r *S3Store) ImportSharedContext(ctx context.Context, dir string, src *S3Store, snapshot string, files []BundleFile, root bool, relocate func(string, []byte) ([]byte, error), authorize func() error) (_ string, err error) {
	if err = ValidPath(dir, false); err != nil {
		return "", err
	}
	if len(files) == 0 || len(files) > BundleFileLimit {
		return "", fail("too_large")
	}
	prefix := ""
	if snapshot != "" {
		if err = snapshotName(snapshot); err != nil {
			return "", err
		}
		prefix = ".folio/shares/" + snapshot + "/"
	}
	r.mu.Lock()
	limits := r.limits
	r.uploading++
	r.mu.Unlock()
	defer func() { r.mu.Lock(); r.uploading--; r.mu.Unlock() }()
	op := s3Operation{ID: nonce(), Kind: "publish", TargetPrefix: dir}
	op.SourcePrefix = ".folio/staging/" + op.ID
	handedOff := false
	defer func() {
		if !handedOff {
			for _, item := range op.Items {
				if e := r.del(item.Source, item.SourceETag); e != nil {
					err = errors.Join(err, e)
				}
			}
		}
	}()
	seen := map[string]bool{}
	var total int64
	for i, f := range files {
		name := f.Path
		if !root {
			name = path.Base(name)
		}
		if seen[name] || ValidPath(name, false) != nil {
			return "", fail("path_invalid")
		}
		seen[name] = true
		key := op.SourcePrefix + "/" + strconv.Itoa(i)
		item, n, e := r.stageShared(ctx, src, prefix, f, key, dir+"/"+name, limits, BundleLimit-total, root, relocate)
		if e != nil {
			return "", e
		}
		total += n
		op.Items = append(op.Items, item)
	}
	for name := range seen {
		for p := path.Dir(name); p != "."; p = path.Dir(p) {
			if seen[p] {
				return "", fail("path_invalid")
			}
		}
	}
	if err = authorize(); err != nil {
		return "", err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if err = ctx.Err(); err != nil {
		return "", err
	}
	if err = r.historyReady(); err != nil {
		return "", err
	}
	if limits != r.limits {
		return "", fail("file_changed")
	}
	if err = r.checkDestination(dir); err != nil {
		return "", err
	}
	if err = r.checkQuota(total); err != nil {
		return "", err
	}
	if err = ctx.Err(); err != nil {
		return "", err
	}
	action, err := r.history.relocate("new", "", dir)
	if err != nil {
		return "", err
	}
	handedOff = true
	if err = r.run(op); err != nil {
		return "", err
	}
	return dir, r.history.complete(action)
}

func (r *S3Store) stageShared(ctx context.Context, src *S3Store, prefix string, f BundleFile, key, target string, l Limits, remaining int64, root bool, relocate func(string, []byte) ([]byte, error)) (s3Item, int64, error) {
	d, m, hash, err := src.verified(ctx, prefix, f.Path, min(remaining, l.Attachment), true)
	if err != nil {
		return s3Item{}, 0, err
	}
	defer d.Close()
	if prefix != "" && hash != f.Revision {
		return s3Item{}, 0, fail("revision_conflict")
	}
	var data io.ReadSeeker = d
	n := m.Size
	if root && m.Viewer == "markdown" {
		b := make([]byte, n)
		if _, err = io.ReadFull(d, b); err != nil {
			return s3Item{}, 0, fail("file_changed")
		}
		b, err = relocate(f.Path, b)
		if err != nil {
			return s3Item{}, 0, err
		}
		data, n, hash = bytes.NewReader(b), int64(len(b)), digest(b)
	}
	header := make([]byte, min(m.Size, 512))
	if _, err = d.ReadAt(header, 0); len(header) > 0 && err != nil {
		return s3Item{}, 0, fail("file_changed")
	}
	if n > min(remaining, attachmentLimit(target, header, l)) {
		return s3Item{}, 0, fail("too_large")
	}
	if err = ctx.Err(); err != nil {
		return s3Item{}, 0, err
	}
	tag, err := r.putReader(key, data, n, "")
	return s3Item{Source: key, SourceETag: tag, Target: target, Hash: hash}, n, err
}
