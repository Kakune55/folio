package storage

import (
	"context"
	"math"
	"path"
	"sort"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
)

// SDK 逐页迭代。配额统计不收集整棵树，存在性探测只取首项。
func (r *S3Store) walkObjects(ctx context.Context, prefix string, recursive, first bool, visit func(s3Object)) error {
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	opts := minio.ListObjectsOptions{Prefix: r.prefix + prefix, Recursive: recursive, FetchOwner: boolPointer(false)}
	if first {
		opts.MaxKeys = 1
	}
	for o := range r.backend.client.ListObjectsIter(ctx, r.backend.opts.Bucket, opts) {
		if o.Err != nil {
			return s3Error(o.Err, false, false)
		}
		if !strings.HasPrefix(o.Key, opts.Prefix) {
			return fail("path_invalid")
		}
		name := strings.TrimPrefix(o.Key, r.prefix)
		if name == "" {
			continue
		}
		if path.Clean(strings.TrimSuffix(name, "/")) != strings.TrimSuffix(name, "/") || strings.ContainsAny(name, "\\\x00") {
			return fail("path_invalid")
		}
		if o.Size < 0 {
			return fail("storage_unavailable")
		}
		visit(s3Object{name, quotedETag(o.ETag), o.Size, o.LastModified})
		if first {
			break
		}
	}
	if ctx.Err() != nil {
		return fail("storage_unavailable")
	}
	return nil
}
func (r *S3Store) under(prefix string, recursive bool) ([]s3Object, error) {
	return r.collect(context.Background(), prefix, recursive)
}
func (r *S3Store) collect(ctx context.Context, prefix string, recursive bool) ([]s3Object, error) {
	var all []s3Object
	err := r.walkObjects(ctx, prefix, recursive, false, func(o s3Object) { all = append(all, o) })
	if err != nil {
		return nil, err
	}
	sort.Slice(all, func(i, j int) bool { return all[i].Name < all[j].Name })
	return all, nil
}
func (r *S3Store) objects() ([]s3Object, error) { return r.under("", true) }
func (r *S3Store) head(name string, limit int64) (s3Object, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	return r.stat(ctx, name, limit)
}
func (r *S3Store) hasDirectory(name string) (bool, error) {
	var first s3Object
	err := r.walkObjects(context.Background(), name+"/", true, true, func(o s3Object) { first = o })
	if err != nil {
		return false, err
	}
	if first.Name == name+"/" && first.Size != 0 {
		return false, fail("unsupported_file_type")
	}
	return first.Name != "", nil
}
func (r *S3Store) exists(name string) (bool, error) {
	_, err := r.head(name, math.MaxInt64)
	if isCode(err, "not_found") {
		return r.hasDirectory(name)
	}
	return err == nil, err
}

// S3 允许 a 和 a/b 并存，Folio 不允许把文件当目录使用。
func (r *S3Store) checkAncestors(dir string) error {
	for ; dir != "." && dir != ""; dir = path.Dir(dir) {
		_, err := r.head(dir, math.MaxInt64)
		if err == nil {
			return fail("not_a_directory")
		}
		if !isCode(err, "not_found") {
			return err
		}
	}
	return nil
}
func (r *S3Store) checkDestination(name string) error {
	if found, err := r.exists(name); err != nil {
		return err
	} else if found {
		return fail("target_exists")
	}
	parent := path.Dir(name)
	if parent == "." {
		return nil
	}
	if err := r.checkAncestors(parent); err != nil {
		return err
	}
	if ok, err := r.hasDirectory(parent); err != nil {
		return err
	} else if !ok {
		return fail("not_found")
	}
	return nil
}

// 查询单个条目及其后代，不能把同名前缀的其他文件当作子项。
func (r *S3Store) subtree(ctx context.Context, name string) ([]s3Object, error) {
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	if name == "" {
		return r.collect(ctx, "", true)
	}
	o, err := r.stat(ctx, name, math.MaxInt64)
	if err == nil {
		if dir, e := r.hasDirectory(name); e != nil {
			return nil, e
		} else if dir {
			return nil, fail("unsupported_file_type")
		}
		return []s3Object{o}, nil
	}
	if !isCode(err, "not_found") {
		return nil, err
	}
	return r.collect(ctx, name+"/", true)
}
