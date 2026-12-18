package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"folio/internal/trash"
	"path"
	"sort"
	"strings"
	"time"
)

type s3Item struct{ Source, SourceETag, Target, Hash string }
type s3Operation struct {
	ID, Kind, SourcePrefix, TargetPrefix, RemoveRecord, RemoveETag string
	Items                                                          []s3Item
	Trash                                                          *trash.Record
}

func (r *S3Store) run(op s3Operation) error {
	r.measured = time.Time{}
	data, err := json.Marshal(op)
	if err != nil {
		return err
	}
	if len(data) > 32<<20 {
		return fail("too_large")
	}
	name := ".folio/operations/" + op.ID + ".json"
	tag, err := r.put(name, data, "")
	if err != nil {
		r.blocked = true
		return err
	}
	r.blocked = true
	if err = r.resume(op, name, tag); err != nil {
		return err
	}
	r.blocked = false
	return nil
}
func (r *S3Store) recover() error {
	r.measured = time.Time{}
	all, err := r.under(".folio/operations/", true)
	if err != nil {
		return err
	}
	for _, o := range all {
		if strings.HasSuffix(o.Name, "/") {
			if o.Size != 0 {
				return fail("unsupported_file_type")
			}
			continue
		}
		if !strings.HasPrefix(o.Name, ".folio/operations/") {
			continue
		}
		data, info, e := r.get(o.Name, 32<<20)
		if e != nil {
			return e
		}
		var op s3Operation
		if json.Unmarshal(data, &op) != nil || op.ID == "" || o.Name != ".folio/operations/"+op.ID+".json" {
			return errors.New("恢复记录无效，保留现场")
		}
		if e = r.validateOperation(op); e != nil {
			return e
		}
		if e = r.resume(op, o.Name, info.ETag); e != nil {
			return e
		}
	}
	r.blocked = false
	return nil
}
func (r *S3Store) validateOperation(op s3Operation) error {
	if !trash.ValidID(op.ID) || len(op.Items) == 0 {
		return errors.New("恢复记录没有文件")
	}
	switch op.Kind {
	case "move", "trash", "restore", "publish":
	default:
		return errors.New("恢复记录操作类型无效")
	}
	if op.TargetPrefix == "" {
		return errors.New("恢复记录缺少目标范围")
	}
	switch op.Kind {
	case "move":
		if !public(op.SourcePrefix) || !public(op.TargetPrefix) || op.SourcePrefix == op.TargetPrefix || strings.HasPrefix(op.TargetPrefix, op.SourcePrefix+"/") {
			return errors.New("移动恢复范围无效")
		}
	case "trash":
		if op.Trash == nil || !trash.ValidID(op.Trash.ID) || ValidPath(op.Trash.Path, false) != nil || op.SourcePrefix != op.Trash.Path || op.TargetPrefix != ".folio/trash/"+op.Trash.ID+"/payload" {
			return errors.New("回收恢复范围无效")
		}
	case "restore":
		parts := strings.Split(op.SourcePrefix, "/")
		if len(parts) != 4 || parts[0] != ".folio" || parts[1] != "trash" || !trash.ValidID(parts[2]) || parts[3] != "payload" || !public(op.TargetPrefix) || op.RemoveRecord != ".folio/trash/"+parts[2]+"/record.json" || op.RemoveETag == "" {
			return errors.New("还原恢复范围无效")
		}
	case "publish":
		if op.SourcePrefix != ".folio/staging/"+op.ID {
			return errors.New("发布暂存范围无效")
		}
		if !public(op.TargetPrefix) {
			parts := strings.Split(op.TargetPrefix, "/")
			if len(parts) != 3 || parts[0] != ".folio" || parts[1] != "shares" || snapshotName(parts[2]) != nil {
				return errors.New("发布目标范围无效")
			}
		}
	}
	for _, i := range op.Items {
		for _, name := range []string{i.Source, i.Target} {
			clean := strings.TrimSuffix(name, "/")
			if clean == "" || path.Clean(clean) != clean || strings.HasPrefix(clean, "/") || strings.ContainsAny(clean, "\\\x00") {
				return errors.New("恢复记录含越界路径")
			}
		}
		if i.Source != op.SourcePrefix && !strings.HasPrefix(i.Source, op.SourcePrefix+"/") {
			return errors.New("恢复源越出操作范围")
		}
		if op.Kind == "publish" {
			if !strings.HasPrefix(i.Target, op.TargetPrefix+"/") || ValidPath(strings.TrimPrefix(i.Target, op.TargetPrefix+"/"), false) != nil {
				return errors.New("发布文件越出目标范围")
			}
		} else if i.Target != op.TargetPrefix+strings.TrimPrefix(i.Source, op.SourcePrefix) {
			return errors.New("恢复目标与源清单不匹配")
		}
		if i.Source == i.Target || i.SourceETag == "" || !strings.HasPrefix(i.Hash, "sha256:") {
			return errors.New("恢复记录缺少原版本")
		}
	}
	return nil
}
func (r *S3Store) resume(op s3Operation, journal, tag string) error {
	if err := r.validateOperation(op); err != nil {
		return err
	}
	// 所有目标均通过完整摘要校验后才能删除任何源。恢复时只补缺失的目标。
	targets := make([]string, len(op.Items))
	for i, item := range op.Items {
		source, se := r.head(item.Source, 1<<30)
		if se != nil && !isCode(se, "not_found") {
			return se
		}
		if se == nil && source.ETag != item.SourceETag {
			return fail("file_changed")
		}
		target, err := r.head(item.Target, 1<<30)
		if isCode(err, "not_found") {
			if se != nil {
				return fail("file_changed")
			}
			if _, err = r.copyItem(item, source); err != nil {
				return err
			}
			target, err = r.head(item.Target, 1<<30)
		} else if err == nil && se == nil {
			if err = r.verifyObject(source, item.Hash); err != nil {
				return err
			}
		}
		if err != nil {
			return err
		}
		if err = r.verifyObject(target, item.Hash); err != nil {
			return err
		}
		targets[i] = target.ETag
	}
	for i, item := range op.Items {
		target, err := r.head(item.Target, 1<<30)
		if err != nil {
			return err
		}
		if target.ETag != targets[i] {
			return fail("revision_conflict")
		}
		source, err := r.head(item.Source, 1<<30)
		if isCode(err, "not_found") {
			continue
		}
		if err != nil {
			return err
		}
		if source.ETag != item.SourceETag {
			return fail("revision_conflict")
		}
		if err = r.del(item.Source, item.SourceETag); err != nil {
			return err
		}
	}
	if op.SourcePrefix != "" {
		if found, e := r.exists(op.SourcePrefix); e != nil {
			return e
		} else if found {
			return fail("file_changed")
		}
	}
	if op.Trash != nil {
		name := ".folio/trash/" + op.Trash.ID + "/record.json"
		data, _ := json.Marshal(op.Trash)
		old, _, err := r.get(name, 65536)
		if err == nil {
			if string(old) != string(data) {
				return fail("revision_conflict")
			}
		} else if isCode(err, "not_found") {
			if _, err = r.put(name, data, ""); err != nil {
				return err
			}
		} else {
			return err
		}
	}
	if op.RemoveRecord != "" {
		_, o, err := r.get(op.RemoveRecord, 65536)
		if err == nil {
			if o.ETag != op.RemoveETag {
				return fail("revision_conflict")
			}
			if err = r.del(op.RemoveRecord, o.ETag); err != nil {
				return err
			}
		} else if !isCode(err, "not_found") {
			return err
		}
	}
	return r.del(journal, tag)
}

// 同一份对象清单同时生成目录版本和恢复计划，避免校验后再次列举或读取另一个版本。
func (r *S3Store) inspect(prefix string) (string, string, []s3Item, error) {
	all, err := r.subtree(context.Background(), prefix)
	if err != nil {
		return "", "", nil, err
	}
	if len(all) == 0 {
		return "", "", nil, fail("not_found")
	}
	hashes := map[string]string{}
	dirs := map[string]bool{}
	children := map[string][]string{}
	items := make([]s3Item, 0, len(all))
	for _, o := range all {
		name := strings.TrimSuffix(o.Name, "/")
		if name != prefix && ValidPath(strings.TrimPrefix(name, prefix+"/"), false) != nil {
			return "", "", nil, fail("path_invalid")
		}
		if o.ETag == "" {
			return "", "", nil, fail("storage_unavailable")
		}
		hash := digest(nil)
		if name == o.Name {
			if o.Size > r.limits.Attachment {
				return "", "", nil, fail("too_large")
			}
			hash, err = r.objectDigest(o)
			if err != nil {
				return "", "", nil, err
			}
			hashes[name] = hash
		} else {
			if o.Size != 0 {
				return "", "", nil, fail("unsupported_file_type")
			}
			dirs[name] = true
		}
		items = append(items, s3Item{Source: o.Name, SourceETag: o.ETag, Hash: hash})
		for child := name; child != prefix; {
			parent := path.Dir(child)
			if parent == "." || parent == child {
				return "", "", nil, fail("path_invalid")
			}
			children[parent] = append(children[parent], child)
			if dirs[parent] {
				break
			}
			dirs[parent] = true
			child = parent
		}
	}
	for dir := range dirs {
		if _, ok := hashes[dir]; ok {
			return "", "", nil, fail("unsupported_file_type")
		}
	}
	var version func(string) (string, string)
	version = func(name string) (string, string) {
		if !dirs[name] {
			return hashes[name], "file"
		}
		keys := children[name]
		sort.Strings(keys)
		var b strings.Builder
		b.WriteString("directory\x00")
		for _, k := range keys {
			rev, kind := version(k)
			fmt.Fprintf(&b, "%d:%s\x00%s\x00%s\x00", len(path.Base(k)), path.Base(k), kind, rev)
		}
		return digest([]byte(b.String())), "directory"
	}
	rev, kind := version(prefix)
	return rev, kind, items, nil
}
func (r *S3Store) payloadRevision(prefix string) (string, string, error) {
	rev, kind, _, err := r.inspect(prefix)
	return rev, kind, err
}
func movePlan(from, to, kind string, items []s3Item) (s3Operation, error) {
	op := s3Operation{ID: nonce(), Kind: kind, SourcePrefix: from, TargetPrefix: to, Items: items}
	for i, item := range items {
		target := to + strings.TrimPrefix(item.Source, from)
		if kind != "restore" && !public(item.Source) || kind != "trash" && !public(target) {
			return op, fail("path_invalid")
		}
		op.Items[i].Target = target
	}
	return op, nil
}
func (r *S3Store) Move(from, to, revision string) error {
	if ValidPath(from, false) != nil || ValidPath(to, false) != nil || from == to || strings.HasPrefix(to, from+"/") {
		return fail("path_invalid")
	}
	if revision == "" {
		return fail("precondition_required")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.historyReady(); err != nil {
		return err
	}
	if err := r.checkDestination(to); err != nil {
		return err
	}
	if err := r.checkAncestors(path.Dir(from)); err != nil {
		return err
	}
	current, _, items, err := r.inspect(from)
	if err != nil {
		return err
	}
	if current != revision {
		return &Error{Code: "revision_conflict", Revision: current}
	}
	op, err := movePlan(from, to, "move", items)
	if err != nil {
		return err
	}
	action, err := r.history.relocate("move", from, to)
	if err != nil {
		return err
	}
	if err = r.run(op); err != nil {
		return err
	}
	return r.history.complete(action)
}
func (r *S3Store) Trash(name, revision string) (*trash.Record, error) {
	if err := ValidPath(name, false); err != nil {
		return nil, err
	}
	if revision == "" {
		return nil, fail("precondition_required")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.historyReady(); err != nil {
		return nil, err
	}
	if err := r.checkAncestors(path.Dir(name)); err != nil {
		return nil, err
	}
	current, kind, items, err := r.inspect(name)
	if err != nil {
		return nil, err
	}
	if current != revision {
		return nil, &Error{Code: "revision_conflict", Revision: current}
	}
	rec := &trash.Record{ID: nonce(), Path: name, Kind: kind, Revision: revision, DeletedAt: time.Now().UTC().Format(time.RFC3339Nano), State: "ready"}
	target := trashHistoryPath(rec.ID)
	if found, e := r.exists(target); e != nil {
		return nil, e
	} else if found {
		return nil, fail("target_exists")
	}
	op, err := movePlan(name, target, "trash", items)
	if err != nil {
		return nil, err
	}
	op.Trash = rec
	action, err := r.history.relocate("trash", name, target)
	if err != nil {
		return nil, err
	}
	if err = r.run(op); err != nil {
		return rec, err
	}
	return rec, r.history.complete(action)
}
func (r *S3Store) trashRecord(id string) (trash.Record, s3Object, error) {
	if !trash.ValidID(id) {
		return trash.Record{}, s3Object{}, fail("trash_not_found")
	}
	data, o, err := r.get(".folio/trash/"+id+"/record.json", 65536)
	if isCode(err, "not_found") {
		return trash.Record{}, o, fail("trash_not_found")
	}
	if err != nil {
		return trash.Record{}, o, err
	}
	var rec trash.Record
	if json.Unmarshal(data, &rec) != nil || rec.ID != id || ValidPath(rec.Path, false) != nil || rec.State != "ready" {
		return rec, o, fail("trash_damaged")
	}
	return rec, o, nil
}
func (r *S3Store) TrashList(offset, limit int) ([]trash.Record, int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.ready(); err != nil {
		return nil, 0, err
	}
	all, err := r.under(".folio/trash/", true)
	if err != nil {
		return nil, 0, err
	}
	records := []trash.Record{}
	for _, o := range all {
		if !strings.HasPrefix(o.Name, ".folio/trash/") || !strings.HasSuffix(o.Name, "/record.json") {
			continue
		}
		id := path.Base(path.Dir(o.Name))
		rec, _, e := r.trashRecord(id)
		if e != nil {
			return nil, 0, e
		}
		records = append(records, rec)
	}
	sortTrash(records)
	n := len(records)
	offset = min(max(offset, 0), n)
	return records[offset:min(offset+max(limit, 0), n)], n, nil
}
func (r *S3Store) Restore(id string) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.historyReady(); err != nil {
		return "", err
	}
	rec, o, err := r.trashRecord(id)
	if err != nil {
		return "", err
	}
	if err := r.checkDestination(rec.Path); err != nil {
		return "", err
	}
	actual, _, items, err := r.inspect(trashHistoryPath(id))
	if err != nil {
		return "", err
	}
	if actual != rec.Revision {
		return "", fail("trash_damaged")
	}
	source := trashHistoryPath(id)
	op, err := movePlan(source, rec.Path, "restore", items)
	if err != nil {
		return "", err
	}
	op.RemoveRecord = ".folio/trash/" + id + "/record.json"
	op.RemoveETag = o.ETag
	action, err := r.history.relocate("restore", source, rec.Path)
	if err != nil {
		return "", err
	}
	if err = r.run(op); err != nil {
		return "", err
	}
	return rec.Path, r.history.complete(action)
}
func (r *S3Store) Purge(id string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.measured = time.Time{}
	if err := r.historyReady(); err != nil {
		return err
	}
	_, record, err := r.trashRecord(id)
	if err != nil {
		return err
	}
	if err = r.history.purge(trashHistoryPath(id)); err != nil {
		return err
	}
	if err = r.removePrefix(".folio/trash/" + id + "/payload/"); err != nil {
		return err
	}
	o, err := r.head(".folio/trash/"+id+"/payload", int64(1<<30))
	if err == nil {
		if err = r.del(o.Name, o.ETag); err != nil {
			return err
		}
	} else if !isCode(err, "not_found") {
		return err
	}
	return r.del(record.Name, record.ETag)
}
func sortTrash(records []trash.Record) {
	sort.Slice(records, func(i, j int) bool { return records[i].DeletedAt > records[j].DeletedAt })
}
