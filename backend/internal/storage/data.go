package storage

import (
	"context"
	"errors"
	"io"
	"os"
	"path"
	"sort"
	"strings"
	"time"

	"folio/internal/fileio"

	"github.com/minio/minio-go/v7"
)

// WalkArchive 仅遍历用户路径；nil 正文表示目录。读取器只在回调内有效。
func (s *Store) WalkArchive(ctx context.Context, visit func(string, io.Reader) error) error {
	var walk func(string) error
	walk = func(name string) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		f, err := fileio.Open(s.root, name, os.O_RDONLY, 0)
		if name != "." && (errors.Is(err, fileio.ErrLink) || errors.Is(err, fileio.ErrUnsafe)) {
			return nil
		}
		if err != nil {
			return mapError(err)
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil {
			return err
		}
		if !info.IsDir() {
			if err = fileio.CheckSingleLink(f); errors.Is(err, fileio.ErrUnsafe) {
				return nil
			} else if err != nil {
				return err
			}
			reader := &io.LimitedReader{R: archiveReader{ctx, f}, N: info.Size()}
			if err = visit(name, reader); err != nil {
				return err
			}
			if reader.N != 0 {
				return fail("file_changed")
			}
			if err = fileio.CheckSingleLink(f); err != nil {
				return err
			}
			return unchanged(f, info)
		}
		if name != "." {
			if err = visit(name+"/", nil); err != nil {
				return err
			}
		}
		for {
			entries, err := f.ReadDir(128)
			for _, entry := range entries {
				rel := path.Join(name, entry.Name())
				if ValidPath(rel, false) == nil && (entry.IsDir() || entry.Type().IsRegular()) {
					if e := walk(rel); e != nil {
						return e
					}
				}
			}
			if err == io.EOF {
				return nil
			}
			if err != nil {
				return err
			}
		}
	}
	return walk(".")
}

type archiveReader struct {
	ctx context.Context
	io.Reader
}

func (r archiveReader) Read(b []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.Reader.Read(b)
}

func (r *S3Store) WalkArchive(ctx context.Context, visit func(string, io.Reader) error) error {
	r.mu.Lock()
	err := r.ready()
	var nodes map[string]s3Object
	if err == nil {
		nodes, err = r.tree()
	}
	r.mu.Unlock()
	if err != nil {
		return err
	}
	names := make([]string, 0, len(nodes))
	for name := range nodes {
		if name != "" {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	for _, name := range names {
		if err := ctx.Err(); err != nil {
			return err
		}
		object := nodes[name]
		if strings.HasSuffix(object.Name, "/") {
			err = visit(object.Name, nil)
		} else {
			err = r.archiveObject(ctx, object, visit)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func (r *S3Store) archiveObject(ctx context.Context, object s3Object, visit func(string, io.Reader) error) error {
	opts := minio.GetObjectOptions{Checksum: true}
	if object.ETag == "" || opts.SetMatchETag(strings.Trim(object.ETag, "\"")) != nil {
		return fail("storage_unavailable")
	}
	f, err := r.backend.client.GetObject(ctx, r.backend.opts.Bucket, r.prefix+object.Name, opts)
	if err != nil {
		return s3Error(err, false, false)
	}
	reader := &io.LimitedReader{R: f, N: object.Size + 1}
	if err = errors.Join(visit(object.Name, reader), f.Close()); err != nil {
		return err
	}
	if reader.N != 1 {
		return fail("file_changed")
	}
	return nil
}

// 根目录和内部布局标记保留，以维持账号与工作区标识；RemoveAll 不跟随被删除的链接。
func (s *Store) EraseData() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.managed || len(s.uploads) != 0 {
		return fail("operation_in_progress")
	}
	if err := eraseDirectory(s.root, ".", ".folio"); err != nil {
		return err
	}
	// 回收仓库持有该目录的根描述符，清除子项但不替换目录。
	if err := eraseDirectory(s.root, ".folio/trash"); err != nil {
		return err
	}
	if err := eraseDirectory(s.root, ".folio/shares"); err != nil {
		return err
	}
	return eraseDirectory(s.root, ".folio", "layout", "identity", "trash", "shares")
}

func eraseDirectory(root *os.Root, name string, keep ...string) error {
	f, err := fileio.Open(root, name, os.O_RDONLY, 0)
	if err != nil {
		return err
	}
	defer f.Close()
	if name != "." {
		root, err = root.OpenRoot(name)
		if err != nil {
			return err
		}
		defer root.Close()
	}
	entries, err := f.Readdirnames(-1)
	if err != nil {
		return err
	}
next:
	for _, entry := range entries {
		for _, preserved := range keep {
			if entry == preserved {
				continue next
			}
		}
		if err = root.RemoveAll(entry); err != nil {
			return err
		}
	}
	return fileio.SyncRoot(root)
}

func (r *S3Store) EraseData() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.uploading != 0 {
		return fail("operation_in_progress")
	}
	r.measured = time.Time{}
	all, err := r.objects()
	if err != nil {
		return err
	}
	for _, object := range all {
		if object.Name != ".folio/layout" {
			if err = r.del(object.Name, object.ETag); err != nil {
				return err
			}
		}
	}
	r.blocked = false
	return nil
}
