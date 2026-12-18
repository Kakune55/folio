package storage

import (
	"bytes"
	"encoding/json"
	"errors"
	"folio/internal/fileio"
	"io"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"
)

// ImportLocalUser 仅供持有应用实例锁的离线命令使用，保留源文件并拒绝覆盖不同对象。
func (b *S3Backend) ImportLocalUser(directory string, id int64) error {
	return b.ImportLocalUserProgress(directory, id, nil)
}
func (b *S3Backend) ImportLocalUserProgress(directory string, id int64, report ProgressFunc) error {
	reportTransfer(report, id, "扫描", 0, 0)
	source, err := OpenManaged(directory, id)
	if err != nil {
		return err
	}
	defer source.Close()
	identity, err := source.Identity()
	if err != nil {
		return err
	}
	prefix := strconv.FormatInt(id, 10) + "/"
	if b.opts.Prefix != "" {
		prefix = b.opts.Prefix + "/" + prefix
	}
	r := &S3Store{backend: b, prefix: prefix, limits: Limits{Text: 100 << 20, Image: 1 << 30, PDF: 1 << 30, Attachment: 1 << 30, ImagePixels: 1_000_000_000}}
	marker, info, err := r.get(".folio/layout", 4096)
	var state map[string]string
	if isCode(err, "not_found") {
		all, e := r.objects()
		if e != nil {
			return e
		}
		if len(all) != 0 {
			return errors.New("迁移目标用户前缀非空，拒绝接管")
		}
		state = map[string]string{"format": "folio-s3-v1", "identity": identity, "importSource": identity, "import": "pending"}
		marker, _ = json.Marshal(state)
		info.ETag, err = r.put(".folio/layout", marker, "")
	} else if err == nil {
		if json.Unmarshal(marker, &state) != nil || state["format"] != "folio-s3-v1" || state["importSource"] != identity || state["identity"] != identity {
			return errors.New("迁移目标不是本工作区的未切换副本")
		}
	}
	if err != nil {
		return err
	}
	if err = r.probe(); err != nil {
		return err
	}
	before, err := localInventory(source.root)
	if err != nil {
		return err
	}
	expected := make(map[string]string, len(before))
	total, done := len(before)-1, 0
	for _, name := range sortedKeys(before) {
		if name == ".folio/layout" {
			continue
		}
		hash, e := r.importEntry(source.root, name, before[name])
		if e != nil {
			return e
		}
		expected[name] = hash
		done++
		reportTransfer(report, id, "复制", done, total)
	}
	after, err := localInventory(source.root)
	if err != nil {
		return err
	}
	if len(before) != len(after) {
		return errors.New("迁移期间源目录发生变化")
	}
	for k, v := range before {
		if after[k] != v {
			return errors.New("迁移期间源内容发生变化")
		}
	}
	all, err := r.objects()
	if err != nil {
		return err
	}
	verified := 0
	for _, o := range all {
		if o.Name == ".folio/layout" {
			continue
		}
		if _, ok := expected[o.Name]; !ok {
			return errors.New("迁移目标含额外对象，拒绝切换")
		}
		if o.Size > 1<<30 {
			return fail("too_large")
		}
		hash, e := r.objectDigest(o)
		if e != nil {
			return e
		}
		if hash != expected[o.Name] {
			return errors.New("迁移对象校验失败")
		}
		delete(expected, o.Name)
		verified++
		reportTransfer(report, id, "校验", verified, total)
	}
	if len(expected) != 0 || verified != total {
		return errors.New("迁移目标缺少对象，拒绝切换")
	}
	// 切换到核心库前先完成每个用户标记；核心库绑定仍阻止普通启动误用半份数据。
	state["import"] = "done"
	marker, _ = json.Marshal(state)
	_, err = r.put(".folio/layout", marker, info.ETag)
	return err
}
func sortedKeys(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
func localInventory(root *os.Root) (map[string]string, error) {
	result := map[string]string{}
	var walk func(string) error
	walk = func(name string) error {
		f, err := fileio.Open(root, name, os.O_RDONLY, 0)
		if err != nil {
			return err
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil {
			return err
		}
		if info.IsDir() {
			if name != "." {
				result[name+"/"] = digest(nil)
			}
			entries, err := f.ReadDir(-1)
			if err != nil {
				return err
			}
			for _, e := range entries {
				if err = walk(path.Join(name, e.Name())); err != nil {
					return err
				}
			}
			return nil
		}
		hash, err := transferFileHash(f)
		if err != nil {
			return err
		}
		result[name] = hash
		return nil
	}
	if err := walk("."); err != nil {
		return nil, err
	}
	return result, nil
}

// 记录文件可能要重算目录版本；其余文件直接从已验证的描述符上传。
func (r *S3Store) importEntry(root *os.Root, name, want string) (string, error) {
	var reader io.ReadSeeker = bytes.NewReader(nil)
	var size int64
	if isTransferRecord(name) {
		data, err := readTransferFile(root, name)
		if err != nil {
			return "", err
		}
		if digest(data) != want {
			return "", fail("file_changed")
		}
		rec, err := transferTrashRecord(data, name)
		if err != nil {
			return "", err
		}
		if rec.Kind == "directory" {
			rec.Revision, _, err = r.payloadRevision(path.Dir(name) + "/payload")
			if err != nil {
				return "", err
			}
			data, err = json.Marshal(rec)
			if err != nil {
				return "", err
			}
			want = digest(data)
		}
		reader = bytes.NewReader(data)
		size = int64(len(data))
	} else if !strings.HasSuffix(name, "/") {
		f, err := fileio.Open(root, name, os.O_RDONLY, 0)
		if err != nil {
			return "", err
		}
		defer f.Close()
		if err = fileio.CheckSingleLink(f); err != nil {
			return "", err
		}
		info, err := regular(f)
		if err != nil {
			return "", err
		}
		size = info.Size()
		if size > 1<<30 {
			return "", fail("too_large")
		}
		reader = io.NewSectionReader(f, 0, size)
	}
	old, err := r.head(name, 1<<30)
	if err == nil {
		if old.Size != size {
			return "", errors.New("目标对象与原件不同，拒绝覆盖")
		}
		if err = r.verifyObject(old, want); err != nil {
			return "", err
		}
	} else if isCode(err, "not_found") {
		if _, err = r.putReader(name, reader, size, ""); err != nil {
			return "", err
		}
	} else {
		return "", err
	}
	return want, nil
}

func transferFileHash(f *os.File) (string, error) {
	if err := fileio.CheckSingleLink(f); err != nil {
		return "", err
	}
	info, err := regular(f)
	if err != nil {
		return "", err
	}
	if info.Size() > 1<<30 {
		return "", fail("too_large")
	}
	hash, err := streamDigest(io.Discard, f, info.Size())
	if err != nil {
		return "", err
	}
	return hash, unchanged(f, info)
}
