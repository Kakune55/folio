package search

import (
	"context"
	"folio/internal/storage"
	"folio/internal/trash"
	"path/filepath"
	"testing"
)

func TestLinkIndexTracksWritesMovesAndRestores(t *testing.T) {
	s, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	repo, err := trash.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer repo.Close()
	s.SetTrash(repo)
	db, err := openDB(filepath.Join(t.TempDir(), "search.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	i := &Index{db: db, store: s}
	i.bodyLimit.Store(4096)
	ctx := context.Background()
	write := func(name, body, rev string) string {
		t.Helper()
		v, err := s.Write(name, body, rev, rev == "")
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	update := func(full bool, names ...string) {
		t.Helper()
		if _, err := i.update(ctx, full, names); err != nil {
			t.Fatal(err)
		}
	}
	check := func(target string, backs, broken, unused int) {
		t.Helper()
		b, e := i.Backlinks(ctx, target, 0, 50)
		if e != nil || len(b.Entries) != backs {
			t.Fatalf("反向 %+v %v", b, e)
		}
		m, e := i.BrokenLinks(ctx, "", 0, 50)
		if e != nil || len(m.Entries) != broken {
			t.Fatalf("失效 %+v %v", m, e)
		}
		u, e := i.UnreferencedAttachments(ctx, 0, 50)
		if e != nil || len(u.Entries) != unused {
			t.Fatalf("未引用 %+v %v", u, e)
		}
	}
	if err := s.Mkdir("empty"); err != nil {
		t.Fatal(err)
	}
	r := write("source.md", "[附件](./a.txt#x) [目录](empty/)", "")
	a := write("a.txt", "附件", "")
	write("sample.csv", "a,b", "")
	update(true)
	check("a.txt", 1, 0, 0)
	if err := s.Move("a.txt", "b.txt", a); err != nil {
		t.Fatal(err)
	}
	update(false, "a.txt", "b.txt")
	check("a.txt", 1, 1, 1)
	write("source.md", "[新](b.txt)", r)
	update(false, "source.md")
	check("b.txt", 1, 0, 0)
	record, err := s.Trash("b.txt", a)
	if err != nil {
		t.Fatal(err)
	}
	update(false, "b.txt")
	check("b.txt", 1, 1, 0)
	if _, err = s.Restore(record.ID); err != nil {
		t.Fatal(err)
	}
	update(false, "b.txt")
	check("b.txt", 1, 0, 0)
}
