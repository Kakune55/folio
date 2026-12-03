package storage

import (
	"database/sql"
	"errors"
	"fmt"
	"log"
	"time"
	"unicode"
)

func DeleteOwnerHistory(tx *sql.Tx, owner int64) error {
	for _, query := range []string{
		"DELETE FROM history_pending WHERE owner=?",
		"DELETE FROM history_versions WHERE owner=?",
		"DELETE FROM history_files WHERE owner=?",
	} {
		if _, err := tx.Exec(query, owner); err != nil {
			return err
		}
	}
	return nil
}

type HistorySource string

const (
	HistoryManual  HistorySource = "manual"
	HistoryAuto    HistorySource = "auto"
	HistoryAPI     HistorySource = "api"
	HistoryLinks   HistorySource = "links"
	HistoryRestore HistorySource = "restore"
	historyPerFile               = 50
	historyMaxRows               = 5000
	historyMaxSize               = 256 << 20
	historyWindow                = 10 * time.Minute
	historyPrefix                = ".folio/history/"
)

type HistoryEntry struct {
	ID       string        `json:"id"`
	FileID   string        `json:"fileId"`
	Path     string        `json:"path"`
	Revision string        `json:"revision"`
	Size     int64         `json:"size"`
	SavedAt  time.Time     `json:"savedAt"`
	Source   HistorySource `json:"source"`
	AuthorID int64         `json:"authorId"`
	Words    int           `json:"words"`
}

type HistoryContent struct {
	HistoryEntry
	Content string `json:"content"`
}

func initHistory(db *sql.DB) error {
	_, err := db.Exec(`
CREATE TABLE IF NOT EXISTS history_files (owner INTEGER NOT NULL, path TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(owner,path), UNIQUE(owner,id));
CREATE TABLE IF NOT EXISTS history_versions (seq INTEGER PRIMARY KEY, owner INTEGER NOT NULL, id TEXT NOT NULL, file TEXT NOT NULL,
 revision TEXT NOT NULL, size INTEGER NOT NULL, words INTEGER NOT NULL, source TEXT NOT NULL, author INTEGER NOT NULL,
 saved INTEGER NOT NULL, touched INTEGER NOT NULL, state INTEGER NOT NULL, UNIQUE(owner,id));
CREATE INDEX IF NOT EXISTS history_file_versions ON history_versions(owner,file,state,seq DESC);
CREATE INDEX IF NOT EXISTS history_owner_versions ON history_versions(owner,state,seq DESC);
CREATE TABLE IF NOT EXISTS history_pending (owner INTEGER PRIMARY KEY, kind TEXT NOT NULL, src TEXT NOT NULL, dst TEXT NOT NULL,
 version TEXT NOT NULL, revision TEXT NOT NULL, at INTEGER NOT NULL);`)
	return err
}

// 所有方法都在对应工作区的锁内调用。SQLite 不持有正文，只记录发布意图和载荷索引。
type versionHistory struct {
	db     *sql.DB
	owner  int64
	now    func() time.Time
	put    func(string, []byte) error
	get    func(string, int64) ([]byte, error)
	remove func(string) error
	probe  func(string, bool) (string, error)
}

type historyAction struct {
	kind, from, to, version, revision string
	at                                int64
}

func historySource(source []HistorySource) HistorySource {
	if len(source) > 0 {
		return source[0]
	}
	return HistoryAPI
}

func historyFailed(err error) error { return fmt.Errorf("%w: %v", fail("history_unavailable"), err) }

func historyWords(data []byte) int {
	count, word, join := 0, false, false
	for _, r := range string(data) {
		switch {
		case unicode.Is(unicode.Han, r):
			count++
			word, join = false, false
		case unicode.IsLetter(r) || unicode.IsNumber(r):
			if !word {
				count++
			}
			word, join = true, false
		case word && !join && unicode.IsMark(r):
		case word && !join && (r == '\'' || r == '’'):
			join = true
		default:
			word, join = false, false
		}
	}
	return count
}

func (h *versionHistory) record(tx *sql.Tx, a historyAction) error {
	_, err := tx.Exec(`INSERT INTO history_pending VALUES(?,?,?,?,?,?,?)`, h.owner, a.kind, a.from, a.to, a.version, a.revision, a.at)
	return err
}

func (h *versionHistory) stage(name string, old []byte, oldRevision, nextRevision string, source HistorySource) (*historyAction, error) {
	if h == nil || old == nil {
		return nil, nil
	}
	if err := h.cleanup(); err != nil {
		return nil, err
	}
	a, err := h.stageMetadata(name, old, oldRevision, nextRevision, source)
	if err != nil {
		return nil, historyFailed(err)
	}
	if a.kind == "staging" {
		if err = h.put(historyPrefix+a.version, old); err != nil {
			// 正文尚未尝试写入；即使载荷 PUT 结果未知，也只能清理这一私有候选。
			if cancel := h.finish(a, false); cancel != nil {
				log.Printf("取消历史候选失败：%v", cancel)
			}
			return nil, historyFailed(err)
		}
		if _, err = h.db.Exec(`UPDATE history_pending SET kind='write' WHERE owner=?`, h.owner); err != nil {
			return nil, historyFailed(err)
		}
		a.kind = "write"
	}
	return a, nil
}

func (h *versionHistory) stageMetadata(name string, old []byte, oldRevision, nextRevision string, source HistorySource) (*historyAction, error) {
	tx, err := h.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var file string
	err = tx.QueryRow(`SELECT id FROM history_files WHERE owner=? AND path=?`, h.owner, name).Scan(&file)
	if errors.Is(err, sql.ErrNoRows) {
		file = nonce()
		_, err = tx.Exec(`INSERT INTO history_files VALUES(?,?,?)`, h.owner, name, file)
	}
	if err != nil {
		return nil, err
	}
	a := &historyAction{kind: "staging", from: name, revision: nextRevision, at: h.now().UnixNano()}
	var id string
	var touched, author int64
	var last HistorySource
	if source == HistoryAuto {
		err = tx.QueryRow(`SELECT id,source,author,touched FROM history_versions WHERE owner=? AND file=? AND state=1 ORDER BY seq DESC LIMIT 1`, h.owner, file).Scan(&id, &last, &author, &touched)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	}
	if last == HistoryAuto && author == h.owner && a.at >= touched && a.at-touched < int64(historyWindow) {
		a.kind, a.version = "merge", id
	} else {
		a.version = nonce()
		if _, err = tx.Exec(`INSERT INTO history_versions(owner,id,file,revision,size,words,source,author,saved,touched,state) VALUES(?,?,?,?,?,?,?,?,?,?,0)`,
			h.owner, a.version, file, oldRevision, len(old), historyWords(old), source, h.owner, a.at, a.at); err != nil {
			return nil, err
		}
	}
	if err = h.record(tx, *a); err != nil {
		return nil, err
	}
	return a, tx.Commit()
}

const historyTree = `(path=? OR (path>=?||'/' AND path<?||'0'))`

func (h *versionHistory) relocate(kind, from, to string) (*historyAction, error) {
	if h == nil {
		return nil, nil
	}
	var found int
	err := h.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM history_files WHERE owner=? AND (`+historyTree+` OR `+historyTree+`))`,
		h.owner, from, from, from, to, to, to).Scan(&found)
	if err != nil {
		return nil, historyFailed(err)
	}
	if found == 0 {
		return nil, nil
	}
	a := &historyAction{kind: kind, from: from, to: to}
	_, err = h.db.Exec(`INSERT INTO history_pending VALUES(?,?,?,?,?,?,?)`, h.owner, kind, from, to, "", "", 0)
	if err != nil {
		return nil, historyFailed(err)
	}
	return a, nil
}

func (h *versionHistory) discard(tx *sql.Tx, path string) error {
	if _, err := tx.Exec(`UPDATE history_versions SET state=2 WHERE owner=? AND file IN (SELECT id FROM history_files WHERE owner=? AND `+historyTree+`)`, h.owner, h.owner, path, path, path); err != nil {
		return err
	}
	_, err := tx.Exec(`DELETE FROM history_files WHERE owner=? AND `+historyTree, h.owner, path, path, path)
	return err
}

func (h *versionHistory) purge(path string) error {
	if h == nil {
		return nil
	}
	if err := func() error {
		tx, err := h.db.Begin()
		if err != nil {
			return err
		}
		defer tx.Rollback()
		if err = h.discard(tx, path); err != nil {
			return err
		}
		return tx.Commit()
	}(); err != nil {
		return historyFailed(err)
	}
	return h.cleanup()
}

func (h *versionHistory) finish(a *historyAction, committed bool) error {
	if a == nil {
		return nil
	}
	tx, err := h.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	switch a.kind {
	case "staging", "write":
		state := 2
		if committed {
			state = 1
		}
		_, err = tx.Exec(`UPDATE history_versions SET state=? WHERE owner=? AND id=?`, state, h.owner, a.version)
		if err == nil && committed {
			_, err = tx.Exec(`UPDATE history_versions SET state=2 WHERE seq IN (
 SELECT seq FROM history_versions WHERE owner=? AND file=(SELECT id FROM history_files WHERE owner=? AND path=?) AND state=1
 ORDER BY seq DESC LIMIT -1 OFFSET ?)`, h.owner, h.owner, a.from, historyPerFile)
		}
		if err == nil && committed {
			_, err = tx.Exec(`UPDATE history_versions SET state=2 WHERE seq IN (
 SELECT seq FROM (SELECT seq,row_number() OVER newer AS n,sum(size) OVER newer AS bytes FROM history_versions WHERE owner=? AND state=1
 WINDOW newer AS (ORDER BY seq DESC ROWS UNBOUNDED PRECEDING)) WHERE n>? OR bytes>?)`, h.owner, historyMaxRows, historyMaxSize)
		}
	case "merge":
		if committed {
			_, err = tx.Exec(`UPDATE history_versions SET touched=? WHERE owner=? AND id=?`, a.at, h.owner, a.version)
		}
	case "move", "trash", "restore", "new":
		if committed {
			err = h.discard(tx, a.to)
			if err == nil && a.kind != "new" {
				_, err = tx.Exec(`UPDATE history_files SET path=?||substr(path,length(?)+1) WHERE owner=? AND `+historyTree,
					a.to, a.from, h.owner, a.from, a.from, a.from)
			}
		}
	}
	if err != nil {
		return err
	}
	if _, err = tx.Exec(`DELETE FROM history_pending WHERE owner=?`, h.owner); err != nil {
		return err
	}
	return tx.Commit()
}

// 从经过既有存储恢复的工作区判断未确认操作是否发布。
func (h *versionHistory) ready() error {
	if h == nil {
		return nil
	}
	var a historyAction
	err := h.db.QueryRow(`SELECT kind,src,dst,version,revision,at FROM history_pending WHERE owner=?`, h.owner).Scan(&a.kind, &a.from, &a.to, &a.version, &a.revision, &a.at)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err == nil {
		err = h.reconcile(&a)
	}
	if err != nil {
		return historyFailed(err)
	}
	return nil
}

func (h *versionHistory) reconcile(a *historyAction) error {
	exists := func(path string) (bool, error) {
		_, err := h.probe(path, false)
		if isCode(err, "not_found") {
			return false, nil
		}
		return err == nil, err
	}
	var committed bool
	var err error
	switch a.kind {
	case "staging":
		// 尚未确认载荷持久化，不可能已尝试覆盖正文。
	case "write", "merge":
		var revision string
		revision, err = h.probe(a.from, true)
		committed = err == nil && revision == a.revision
		if isCode(err, "not_found") {
			err = nil
		}
		if committed && a.kind == "write" {
			var size int64
			var rev string
			if err = h.db.QueryRow(`SELECT revision,size FROM history_versions WHERE owner=? AND id=?`, h.owner, a.version).Scan(&rev, &size); err == nil {
				_, err = h.payload(a.version, rev, size)
			}
		}
	case "move", "trash":
		var source bool
		if source, err = exists(a.from); err == nil && !source {
			committed, err = exists(a.to)
			// 跨盘回收可能仅完成原件隔离；其清单仍可用于恢复。
			if err == nil && !committed && a.kind == "trash" {
				committed, err = exists(a.to[:len(a.to)-len("payload")] + "record.json")
			}
		}
	case "restore", "new":
		committed, err = exists(a.to)
	default:
		return errors.New("历史操作记录无效")
	}
	if err != nil {
		return err
	}
	return h.finish(a, committed)
}

func (h *versionHistory) complete(a *historyAction) error {
	if a == nil {
		return nil
	}
	if err := h.finish(a, true); err != nil {
		return fmt.Errorf("%w: 确认历史记录失败：%v", fail("durability_uncertain"), err)
	}
	if err := h.cleanup(); err != nil {
		// 载荷仍通过 SQLite 待清理队列追踪；下次写入快照前必须先腾出空间。
		log.Printf("历史已发布，旧载荷待重试清理：%v", err)
	}
	return nil
}

func (h *versionHistory) cancel(a *historyAction) {
	if err := h.finish(a, false); err != nil {
		log.Printf("取消历史记录失败，下次访问时复核：%v", err)
	}
}

func (h *versionHistory) cleanup() error {
	rows, err := h.db.Query(`SELECT id FROM history_versions WHERE owner=? AND state=2`, h.owner)
	if err != nil {
		return historyFailed(err)
	}
	ids := []string{}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return historyFailed(err)
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return historyFailed(err)
	}
	for _, id := range ids {
		if !validHistoryID(id) {
			return historyFailed(errors.New("历史清理记录 ID 无效"))
		}
		if err = h.remove(historyPrefix + id); err != nil && !isCode(err, "not_found") {
			return historyFailed(err)
		}
		if _, err = h.db.Exec(`DELETE FROM history_versions WHERE owner=? AND id=? AND state=2`, h.owner, id); err != nil {
			return historyFailed(err)
		}
	}
	if len(ids) != 0 {
		_, err = h.db.Exec(`DELETE FROM history_files WHERE owner=? AND NOT EXISTS (SELECT 1 FROM history_versions WHERE owner=? AND file=history_files.id)`, h.owner, h.owner)
	}
	if err != nil {
		return historyFailed(err)
	}
	return nil
}

const historySelect = `SELECT v.id,v.file,f.path,v.revision,v.size,v.saved,v.source,v.author,v.words FROM history_versions v
 JOIN history_files f ON f.owner=v.owner AND f.id=v.file WHERE v.owner=? AND f.path=? AND v.state=1`

func scanHistory(row interface{ Scan(...any) error }) (HistoryEntry, error) {
	var entry HistoryEntry
	var saved int64
	err := row.Scan(&entry.ID, &entry.FileID, &entry.Path, &entry.Revision, &entry.Size, &saved, &entry.Source, &entry.AuthorID, &entry.Words)
	entry.SavedAt = time.Unix(0, saved).UTC()
	return entry, err
}

func (h *versionHistory) list(name string, offset, limit int) ([]HistoryEntry, int, error) {
	entries := []HistoryEntry{}
	if h == nil {
		return entries, 0, nil
	}
	var total int
	if err := h.db.QueryRow(`SELECT count(*) FROM (`+historySelect+`)`, h.owner, name).Scan(&total); err != nil {
		return nil, 0, historyFailed(err)
	}
	rows, err := h.db.Query(historySelect+` ORDER BY v.seq DESC LIMIT ? OFFSET ?`, h.owner, name, limit, offset)
	if err != nil {
		return nil, 0, historyFailed(err)
	}
	defer rows.Close()
	for rows.Next() {
		entry, err := scanHistory(rows)
		if err != nil {
			return nil, 0, historyFailed(err)
		}
		entries = append(entries, entry)
	}
	if err = rows.Err(); err != nil {
		return nil, 0, historyFailed(err)
	}
	return entries, total, nil
}

func (h *versionHistory) payload(id, rev string, size int64) ([]byte, error) {
	if !validHistoryID(id) || size < 0 || size > 100<<20 {
		return nil, fail("history_damaged")
	}
	data, err := h.get(historyPrefix+id, size)
	if isCode(err, "not_found") || isCode(err, "too_large") || err == nil && (int64(len(data)) != size || digest(data) != rev || textBytes(data) != nil) {
		return nil, fail("history_damaged")
	}
	if err != nil {
		return nil, historyFailed(err)
	}
	return data, nil
}

func (h *versionHistory) read(name, id string) (*HistoryContent, error) {
	if h == nil {
		return nil, fail("history_not_found")
	}
	entry, err := scanHistory(h.db.QueryRow(historySelect+` AND v.id=?`, h.owner, name, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fail("history_not_found")
	}
	if err != nil {
		return nil, historyFailed(err)
	}
	data, err := h.payload(id, entry.Revision, entry.Size)
	if err != nil {
		return nil, err
	}
	return &HistoryContent{entry, string(data)}, nil
}
