package storage

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"folio/internal/fileio"
	"folio/internal/trash"
	"io"
	"os"
	"path"
	"strings"
	"time"
)

// ExportLocalUser 仅供停服迁移使用；目标由调用方确认为空或为同一次迁移的未完成副本。
func (b *S3Backend) ExportLocalUser(directory string, id int64, report ProgressFunc) error {
	reportTransfer(report, id, "扫描", 0, 0)
	workspace, err := b.OpenUser(id)
	if err != nil {
		return err
	}
	r := workspace.(*S3Store)
	r.mu.Lock()
	defer r.mu.Unlock()
	if err = r.ready(); err != nil {
		return err
	}
	before, err := r.objects()
	if err != nil {
		return err
	}
	target, err := OpenManaged(directory, id)
	if err != nil {
		return err
	}
	defer target.Close()
	expected := map[string]string{".folio/": digest(nil), ".folio/trash/": digest(nil), ".folio/shares/": digest(nil), ".folio/identity": digest([]byte(r.identity))}
	marker, err := readTransferFile(target.root, ".folio/layout")
	if err != nil {
		return err
	}
	expected[".folio/layout"] = digest(marker)
	if err = writeTransferFile(target.root, ".folio/identity", []byte(r.identity)); err != nil {
		return err
	}
	total, done := 0, 0
	for _, o := range before {
		if o.Name != ".folio/layout" && o.Name != ".folio/identity" {
			total++
		}
	}
	for _, o := range before {
		if o.Name == ".folio/layout" || o.Name == ".folio/identity" {
			continue
		}
		name := strings.TrimSuffix(o.Name, "/")
		if err = validTransferPath(name); err != nil {
			return err
		}
		for parent := path.Dir(name); parent != "."; parent = path.Dir(parent) {
			expected[parent+"/"] = digest(nil)
		}
		expected[o.Name], err = r.exportEntry(target.root, o)
		if err != nil {
			return err
		}
		done++
		reportTransfer(report, id, "复制", done, total)
	}
	actual, err := localInventory(target.root)
	if err != nil {
		return err
	}
	if len(actual) != len(expected) {
		return errors.New("本地目标包含额外或缺失条目，拒绝切换")
	}
	keys := sortedKeys(expected)
	for i, name := range keys {
		if actual[name] != expected[name] {
			return errors.New("本地目标校验失败，原件保留")
		}
		reportTransfer(report, id, "校验", i+1, len(keys))
	}
	after, err := r.objects()
	if err != nil {
		return err
	}
	if len(before) != len(after) {
		return fail("file_changed")
	}
	for i := range before {
		if before[i].Name != after[i].Name || before[i].ETag != after[i].ETag || before[i].Size != after[i].Size {
			return fail("file_changed")
		}
	}
	return nil
}
func validTransferPath(name string) error {
	if name == ".folio" {
		return nil
	}
	if strings.HasPrefix(name, ".folio/") {
		name = strings.TrimPrefix(name, ".folio/")
	}
	return ValidPath(name, false)
}

// 回收目录的 payload 内也可能有用户自己的 record.json。
func isTransferRecord(name string) bool {
	return strings.HasPrefix(name, ".folio/trash/") && strings.Count(name, "/") == 3 && strings.HasSuffix(name, "/record.json")
}
func transferTrashRecord(data []byte, name string) (trash.Record, error) {
	var rec trash.Record
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&rec) != nil || decoder.Decode(new(any)) != io.EOF || rec.State != "ready" || rec.ID != path.Base(path.Dir(name)) || !trash.ValidID(rec.ID) || ValidPath(rec.Path, false) != nil || (rec.Kind != "file" && rec.Kind != "directory") {
		return rec, errors.New("存在损坏或未完成的回收记录，请先在源后端处理")
	}
	return rec, nil
}
func transferDir(root *os.Root, name string) error {
	if name == "." {
		return nil
	}
	current := ""
	for _, part := range strings.Split(name, "/") {
		current = path.Join(current, part)
		if err := root.Mkdir(current, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return err
		}
		f, err := fileio.Open(root, current, os.O_RDONLY, 0)
		if err != nil {
			return err
		}
		info, err := f.Stat()
		f.Close()
		if err != nil {
			return err
		}
		if !info.IsDir() {
			return fail("target_exists")
		}
	}
	return nil
}
func (r *S3Store) exportEntry(root *os.Root, o s3Object) (string, error) {
	if o.Size > 1<<30 {
		return "", fail("too_large")
	}
	name := o.Name
	if strings.HasSuffix(name, "/") {
		if o.Size != 0 {
			return "", fail("unsupported_file_type")
		}
		return digest(nil), transferDir(root, strings.TrimSuffix(name, "/"))
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if isTransferRecord(name) {
		if o.Size > 65536 {
			return "", fail("too_large")
		}
		data, err := r.readPart(ctx, o, o.Size)
		if err != nil {
			return "", err
		}
		rec, err := transferTrashRecord(data, name)
		if err != nil {
			return "", err
		}
		// 目录版本含本地权限位，重新计算恢复校验；正文、附件与快照字节不变。
		if rec.Kind == "directory" {
			rec.Revision, _, err = revisionOf(rootOpener(root), path.Dir(name)+"/payload")
			if err != nil {
				return "", err
			}
			data, err = json.Marshal(rec)
			if err != nil {
				return "", err
			}
		}
		return digest(data), writeTransferFile(root, name, data)
	}
	body, err := r.openPart(ctx, o, 0, o.Size)
	if err != nil {
		return "", err
	}
	defer body.Close()
	return writeTransferStream(root, name, body, o.Size)
}

func readTransferFile(root *os.Root, name string) ([]byte, error) {
	f, err := fileio.Open(root, name, os.O_RDONLY, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	if err = fileio.CheckSingleLink(f); err != nil {
		return nil, err
	}
	data, err := io.ReadAll(io.LimitReader(f, 65536+1))
	if err != nil {
		return nil, err
	}
	if len(data) > 65536 {
		return nil, fail("too_large")
	}
	return data, nil
}
func writeTransferFile(root *os.Root, name string, data []byte) error {
	_, err := writeTransferStream(root, name, bytes.NewReader(data), int64(len(data)))
	return err
}
func writeTransferStream(root *os.Root, name string, src io.Reader, size int64) (string, error) {
	if err := transferDir(root, path.Dir(name)); err != nil {
		return "", err
	}
	if _, err := root.Lstat(name); err == nil {
		f, e := fileio.Open(root, name, os.O_RDONLY, 0)
		if e != nil {
			return "", e
		}
		defer f.Close()
		existing, e := transferFileHash(f)
		if e != nil {
			return "", e
		}
		hash, e := streamDigest(io.Discard, src, size)
		if e != nil {
			return "", e
		}
		if existing != hash {
			return "", errors.New("目标文件与源内容不同，拒绝覆盖")
		}
		return hash, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	parent, err := root.OpenRoot(path.Dir(name))
	if err != nil {
		return "", err
	}
	defer parent.Close()
	hash := sha256.Sum256([]byte(name))
	temp := ".folio-tmp-migrate-" + hex.EncodeToString(hash[:])
	if err = parent.Remove(temp); err != nil && !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	f, err := parent.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return "", err
	}
	defer parent.Remove(temp)
	result, err := streamDigest(f, src, size)
	if err == nil {
		err = f.Sync()
	}
	err = errors.Join(err, f.Close())
	if err != nil {
		return "", err
	}
	if err = fileio.Rename(parent, temp, parent, path.Base(name)); err != nil {
		return "", err
	}
	return result, fileio.SyncRoot(parent)
}
