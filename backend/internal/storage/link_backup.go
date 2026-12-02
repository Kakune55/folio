package storage

import (
	"encoding/json"
	"folio/internal/fileio"
	"folio/internal/trash"
	"io"
	"os"
	"path"
	"time"
)

// 保留改写前已读取的精确版本，复用回收站的无覆盖恢复；不会移动或修改源文件。
func linkBackupPath(name, id string) string {
	base := "链接更新前-" + id + ".md"
	if copy := path.Join(path.Dir(name), base); ValidPath(copy, false) == nil {
		return copy
	}
	return base
}

func (s *Store) SaveLinkBackup(name, body, revision string) (string, error) {
	if err := ValidPath(name, false); err != nil {
		return "", err
	}
	if digest([]byte(body)) != revision {
		return "", fail("revision_conflict")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.trash == nil {
		return "", fail("trash_unavailable")
	}
	if err := s.checkQuota(int64(len(body))); err != nil {
		return "", err
	}
	record, err := s.trash.Create(linkBackupPath(name, nonce()), "file", revision)
	if err != nil {
		return "", err
	}
	if err = s.saveLinkBackup(record, body); err != nil {
		// 正文未改写，失败的副本可安全清理；清理失败仍留下可诊断的回收记录。
		_ = s.trash.Remove(record.ID)
		return "", err
	}
	return record.ID, nil
}

func (s *Store) saveLinkBackup(record trash.Record, body string) error {
	root, err := s.trash.Directory(record.ID)
	if err != nil {
		return err
	}
	defer root.Close()
	f, err := root.OpenFile("payload", os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	if _, err = io.WriteString(f, body); err != nil {
		return err
	}
	if err = fileio.Sync(f); err != nil {
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	if err = fileio.SyncRoot(root); err != nil {
		return err
	}
	record.Stage, record.State = "", "ready"
	return s.trash.Write(record)
}

func (r *S3Store) SaveLinkBackup(name, body, revision string) (string, error) {
	if err := ValidPath(name, false); err != nil {
		return "", err
	}
	if digest([]byte(body)) != revision {
		return "", fail("revision_conflict")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.ready(); err != nil {
		return "", err
	}
	id := nonce()
	record := trash.Record{ID: id, Path: linkBackupPath(name, id), Kind: "file", Revision: revision, DeletedAt: time.Now().UTC().Format(time.RFC3339Nano), State: "ready"}
	data, err := json.Marshal(record)
	if err != nil {
		return "", err
	}
	if err = r.checkQuota(int64(len(body) + len(data))); err != nil {
		return "", err
	}
	prefix := ".folio/trash/" + id + "/"
	if _, err = r.put(prefix+"payload", []byte(body), ""); err != nil {
		return "", err
	}
	// 发布结果未知时保留载荷，绝不凭猜测删除可能已就绪的恢复副本。
	if _, err = r.put(prefix+"record.json", data, ""); err != nil {
		return "", err
	}
	return id, nil
}
