package search

import (
	"context"
	"database/sql"
	"folio/internal/links"
	"folio/internal/storage"
	"time"
)

const linkSchema = `
CREATE TABLE IF NOT EXISTS link_paths(path TEXT PRIMARY KEY, stamp TEXT NOT NULL, attachment INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS file_links(
 source TEXT NOT NULL, target TEXT NOT NULL, query TEXT NOT NULL, fragment TEXT NOT NULL,
 start INTEGER NOT NULL, end INTEGER NOT NULL, kind TEXT NOT NULL, raw TEXT NOT NULL,
 line INTEGER NOT NULL, col INTEGER NOT NULL, excerpt TEXT NOT NULL,
 PRIMARY KEY(source,start)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS file_links_target ON file_links(target);`

func clearLinkPath(ctx context.Context, tx *sql.Tx, name string) error {
	for _, q := range []string{"DELETE FROM documents WHERE path=?", "DELETE FROM link_paths WHERE path=?", "DELETE FROM file_links WHERE source=?"} {
		if _, err := tx.ExecContext(ctx, q, name); err != nil {
			return err
		}
	}
	return nil
}

func indexLinks(ctx context.Context, tx *sql.Tx, entry storage.IndexEntry, body string) error {
	if _, err := tx.ExecContext(ctx, "INSERT INTO link_paths(path,stamp,attachment) VALUES(?,?,?)", entry.Path, entry.Stamp, !entry.Directory && links.Attachment(entry.Path)); err != nil {
		return err
	}
	for _, l := range links.Parse(entry.Path, body) {
		if _, err := tx.ExecContext(ctx, "INSERT INTO file_links VALUES(?,?,?,?,?,?,?,?,?,?,?)", l.Source, l.Target, l.Query, l.Fragment, l.Start, l.End, l.Kind, l.Raw, l.Line, l.Column, l.Excerpt); err != nil {
			return err
		}
	}
	return nil
}

type LinkPage struct {
	Entries   []links.Link `json:"entries"`
	Truncated bool         `json:"truncated"`
	Status    Status       `json:"status"`
}

type AttachmentPage struct {
	Entries   []string `json:"entries"`
	Truncated bool     `json:"truncated"`
	Status    Status   `json:"status"`
}

func (i *Index) Backlinks(ctx context.Context, target string, offset, limit int) (LinkPage, error) {
	return i.linkPage(ctx, `target=?`, []any{target}, offset, limit)
}

// MoveSources 在已排队的索引更新结束后取候选文件，正文和版本仍由文件存储重新核对。
func (i *Index) MoveSources(ctx context.Context, from string, limit int) ([]string, error) {
	tick := time.NewTicker(50 * time.Millisecond)
	defer tick.Stop()
	for i.Status().Indexing {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-tick.C:
		}
	}
	i.dbMu.RLock()
	defer i.dbMu.RUnlock()
	if i.db == nil || i.Status().Warning != "" {
		return nil, ErrUnavailable
	}
	prefix := from + "/"
	upper := from + "0" // BINARY 排序下紧接 / 的 ASCII 字符。
	rows, err := i.db.QueryContext(ctx, `SELECT source FROM file_links WHERE target=? OR (target>=? AND target<?)
	 UNION SELECT source FROM file_links WHERE source=? OR (source>=? AND source<?) ORDER BY source LIMIT ?`, from, prefix, upper, from, prefix, upper, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var names []string
	for rows.Next() {
		var name string
		if err = rows.Scan(&name); err != nil {
			return nil, err
		}
		names = append(names, name)
	}
	return names, rows.Err()
}

func (i *Index) BrokenLinks(ctx context.Context, source string, offset, limit int) (LinkPage, error) {
	filter := `target!='' AND NOT EXISTS(SELECT 1 FROM link_paths WHERE path=target)`
	var args []any
	if source != "" {
		filter = `source=? AND ` + filter
		args = append(args, source)
	}
	return i.linkPage(ctx, filter, args, offset, limit)
}

func (i *Index) linkPage(ctx context.Context, filter string, args []any, offset, limit int) (LinkPage, error) {
	i.dbMu.RLock()
	defer i.dbMu.RUnlock()
	page := LinkPage{Entries: []links.Link{}, Status: i.Status()}
	if i.db == nil {
		return page, ErrUnavailable
	}
	rows, err := i.db.QueryContext(ctx, `SELECT source,target,query,fragment,start,end,kind,raw,line,col,excerpt FROM file_links WHERE `+filter+` ORDER BY source,start LIMIT ? OFFSET ?`, append(args, limit+1, offset)...)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	for rows.Next() {
		if len(page.Entries) == limit {
			page.Truncated = true
			break
		}
		var l links.Link
		if err := rows.Scan(&l.Source, &l.Target, &l.Query, &l.Fragment, &l.Start, &l.End, &l.Kind, &l.Raw, &l.Line, &l.Column, &l.Excerpt); err != nil {
			return page, err
		}
		page.Entries = append(page.Entries, l)
	}
	return page, rows.Err()
}

func (i *Index) UnreferencedAttachments(ctx context.Context, offset, limit int) (AttachmentPage, error) {
	i.dbMu.RLock()
	defer i.dbMu.RUnlock()
	page := AttachmentPage{Entries: []string{}, Status: i.Status()}
	if i.db == nil {
		return page, ErrUnavailable
	}
	rows, err := i.db.QueryContext(ctx, `SELECT path FROM link_paths WHERE attachment=1 AND NOT EXISTS(SELECT 1 FROM file_links WHERE target=path) ORDER BY path LIMIT ? OFFSET ?`, limit+1, offset)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	for rows.Next() {
		if len(page.Entries) == limit {
			page.Truncated = true
			break
		}
		var name string
		if err := rows.Scan(&name); err != nil {
			return page, err
		}
		page.Entries = append(page.Entries, name)
	}
	return page, rows.Err()
}
