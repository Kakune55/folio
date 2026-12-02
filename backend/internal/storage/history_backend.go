package storage

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"strings"
	"time"

	"folio/internal/fileio"

	"github.com/minio/minio-go/v7"
)

func (h *versionHistory) newLocal(parent *os.Root, base, name string) (*historyAction, error) {
	if h == nil {
		return nil, nil
	}
	if _, err := parent.Lstat(base); err == nil {
		return nil, fail("target_exists")
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, mapError(err)
	}
	return h.relocate("new", "", name)
}

func trashHistoryPath(id string) string { return ".folio/trash/" + id + "/payload" }

func historyEligible(name string, data []byte, limits Limits) bool {
	if int64(len(data)) > limits.Text || textBytes(data) != nil {
		return false
	}
	m, _ := metadataBytes(name, data, time.Time{}, limits)
	return m.Viewer == "markdown" || m.Viewer == "text" || m.Viewer == "table"
}

func (s *Store) attachHistory(db *sql.DB, owner int64) {
	s.history = &versionHistory{db: db, owner: owner, now: time.Now,
		put: func(name string, data []byte) error {
			dir := strings.TrimSuffix(historyPrefix, "/")
			if err := transferDir(s.root, dir); err != nil {
				return err
			}
			private, err := s.root.OpenRoot(".folio")
			if err != nil {
				return err
			}
			defer private.Close()
			if err = fileio.SyncRoot(private); err != nil {
				return err
			}
			root, err := s.root.OpenRoot(dir)
			if err != nil {
				return err
			}
			defer root.Close()
			f, err := root.OpenFile(strings.TrimPrefix(name, historyPrefix), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
			if err != nil {
				return err
			}
			if _, err = f.Write(data); err == nil {
				err = fileio.Sync(f)
			}
			if err = joinClose(err, f); err != nil {
				return err
			}
			return fileio.SyncRoot(root)
		},
		get: func(name string, size int64) ([]byte, error) { return s.historyText(name, size) },
		remove: func(name string) error {
			dir := strings.TrimSuffix(historyPrefix, "/")
			f, err := s.open(dir, os.O_RDONLY, 0)
			if err != nil {
				return err
			}
			f.Close()
			root, err := s.root.OpenRoot(dir)
			if err != nil {
				return mapError(err)
			}
			defer root.Close()
			if err = root.Remove(strings.TrimPrefix(name, historyPrefix)); err != nil && !errors.Is(err, os.ErrNotExist) {
				return mapError(err)
			}
			return fileio.SyncRoot(root)
		},
		probe: func(name string, version bool) (string, error) {
			if version {
				rev, _, err := s.attachmentVersion(name, 1<<30)
				return rev, err
			}
			f, err := s.open(name, os.O_RDONLY, 0)
			if f != nil {
				f.Close()
			}
			return "", err
		},
	}
}

func (s *Store) historyText(name string, limit int64) ([]byte, error) {
	f, err := s.open(name, os.O_RDONLY, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	if err = fileio.CheckSingleLink(f); err != nil {
		return nil, mapError(err)
	}
	data, _, err := read(f, limit)
	return data, err
}

func (r *S3Store) attachHistory(db *sql.DB, owner int64) {
	r.history = &versionHistory{db: db, owner: owner, now: time.Now,
		put: func(name string, data []byte) error { _, err := r.put(name, data, ""); return err },
		get: func(name string, size int64) ([]byte, error) { data, _, err := r.get(name, size); return data, err },
		remove: func(name string) error {
			ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
			defer cancel()
			o, err := r.backend.client.StatObject(ctx, r.backend.opts.Bucket, r.prefix+name, minio.StatObjectOptions{})
			if err != nil {
				return s3Error(err, false, false)
			}
			return r.del(name, quotedETag(o.ETag))
		},
		probe: func(name string, version bool) (string, error) {
			if version {
				data, _, err := r.get(name, 1<<30)
				return digest(data), err
			}
			all, err := r.objects()
			if err != nil {
				return "", err
			}
			for _, o := range all {
				if o.Name == name || strings.HasPrefix(o.Name, name+"/") {
					return "", nil
				}
			}
			return "", fail("not_found")
		},
	}
}

func (r *S3Store) historyReady() error {
	if err := r.ready(); err != nil {
		return err
	}
	return r.history.ready()
}

func historyPath(name, id string) error {
	if err := ValidPath(name, false); err != nil {
		return err
	}
	if !validHistoryID(id) {
		return fail("history_not_found")
	}
	return nil
}

func validHistoryID(id string) bool {
	if len(id) != 32 {
		return false
	}
	for _, c := range id {
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}

func (s *Store) checkHistoryText(name string) error {
	data, err := s.historyText(name, s.limits.Text)
	if err == nil && !historyEligible(name, data, s.limits) {
		return fail("unsupported_file_type")
	}
	return err
}

func (r *S3Store) checkHistoryText(name string) error {
	data, _, err := r.get(name, r.limits.Text)
	if err == nil && !historyEligible(name, data, r.limits) {
		return fail("unsupported_file_type")
	}
	return err
}

func (s *Store) HistoryList(name string, offset, limit int) ([]HistoryEntry, int, error) {
	if err := ValidPath(name, false); err != nil {
		return nil, 0, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.history.ready(); err != nil {
		return nil, 0, err
	}
	if err := s.checkHistoryText(name); err != nil {
		return nil, 0, err
	}
	return s.history.list(name, offset, limit)
}

func (r *S3Store) HistoryList(name string, offset, limit int) ([]HistoryEntry, int, error) {
	if err := ValidPath(name, false); err != nil {
		return nil, 0, err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.historyReady(); err != nil {
		return nil, 0, err
	}
	if err := r.checkHistoryText(name); err != nil {
		return nil, 0, err
	}
	return r.history.list(name, offset, limit)
}

func (s *Store) ReadHistory(name, id string) (*HistoryContent, error) {
	if err := historyPath(name, id); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.history.ready(); err != nil {
		return nil, err
	}
	if err := s.checkHistoryText(name); err != nil {
		return nil, err
	}
	return s.history.read(name, id)
}

func (r *S3Store) ReadHistory(name, id string) (*HistoryContent, error) {
	if err := historyPath(name, id); err != nil {
		return nil, err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.historyReady(); err != nil {
		return nil, err
	}
	if err := r.checkHistoryText(name); err != nil {
		return nil, err
	}
	return r.history.read(name, id)
}

func (s *Store) RestoreHistory(name, id, revision string) (string, error) {
	if err := historyPath(name, id); err != nil {
		return "", err
	}
	if revision == "" {
		return "", fail("precondition_required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.history.ready(); err != nil {
		return "", err
	}
	entry, err := s.history.read(name, id)
	if err != nil {
		return "", err
	}
	return s.write(name, entry.Content, revision, false, HistoryRestore)
}

func (r *S3Store) RestoreHistory(name, id, revision string) (string, error) {
	if err := historyPath(name, id); err != nil {
		return "", err
	}
	if revision == "" {
		return "", fail("precondition_required")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.historyReady(); err != nil {
		return "", err
	}
	entry, err := r.history.read(name, id)
	if err != nil {
		return "", err
	}
	if entry.Size > r.limits.Text {
		return "", fail("too_large")
	}
	return r.write(name, []byte(entry.Content), revision, false, HistoryRestore)
}
