package httpapi

import (
	"encoding/json"
	"folio/internal/auth"
	"folio/internal/storage"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHistoryHTTPConditionsPermissionsAndSources(t *testing.T) {
	e := newMCPTestEnv(t, "")
	entry, err := e.handler.get(1)
	if err != nil {
		t.Fatal(err)
	}
	_, writer := e.token(1, auth.TokenPermissions{Files: "write", Search: "none", Trash: "none"})
	_, reader := e.token(1, auth.TokenPermissions{Files: "read", Search: "none", Trash: "none"})
	cookie, principal, err := e.accounts.Login("admin", "mcp-admin-password-2026", "", "history")
	if err != nil {
		t.Fatal(err)
	}
	call := func(method, route, secret, etag, hint, body string, want int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, "/api/v1"+route, strings.NewReader(body))
		if secret != "" {
			r.Header.Set("Authorization", "Bearer "+secret)
		} else {
			r.AddCookie(&http.Cookie{Name: cookieName, Value: cookie})
			r.Header.Set("X-CSRF-Token", principal.CSRF)
		}
		r.Header.Set("X-Folio-Workspace", entry.id)
		r.Header.Set("X-Folio-Save-Source", hint)
		r.Header.Set("If-Match", etag)
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		e.handler.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s：%d != %d：%s", method, route, w.Code, want, w.Body.String())
		}
		return w
	}
	const name, write, list = "history.md", "/files/content?path=history.md", "/files/history?path=history.md"
	start, err := entry.store.Write(name, "\ufeff原文\r\n", "", true)
	if err != nil {
		t.Fatal(err)
	}
	old := `"` + start + `"`
	a := call("PUT", write, "", old, "manual", `{"content":"a\n"}`, 200).Header().Get("ETag")
	b := call("PUT", write, "", a, "auto", `{"content":"b\n"}`, 200).Header().Get("ETag")
	c := call("PUT", write, writer, b, "auto", `{"content":"c\n"}`, 200).Header().Get("ETag")
	d := call("PATCH", write, writer, c, "", `{"diff":"@@ -1 +1 @@\n-c\n+d\n"}`, 200).Header().Get("ETag")
	var page struct{ Entries []storage.HistoryEntry }
	if err = json.Unmarshal(call("GET", list, reader, "", "", "", 200).Body.Bytes(), &page); err != nil || len(page.Entries) != 4 {
		t.Fatal(page, err)
	}
	for i, source := range []storage.HistorySource{storage.HistoryAPI, storage.HistoryAPI, storage.HistoryAuto, storage.HistoryManual} {
		if page.Entries[i].Source != source || page.Entries[i].AuthorID != principal.ID {
			t.Fatal(page.Entries[i])
		}
	}
	id := page.Entries[3].ID
	query := "?path=history.md&id=" + id
	read := call("GET", "/files/history/content"+query, reader, "", "", "", 200)
	var snapshot storage.HistoryContent
	if err = json.Unmarshal(read.Body.Bytes(), &snapshot); err != nil || snapshot.Content != "\ufeff原文\r\n" {
		t.Fatal(snapshot, err)
	}
	if _, err := entry.store.Write("unrelated.md", "原件不动", "", true); err != nil {
		t.Fatal(err)
	}
	call("GET", "/files/history/content?path=unrelated.md&id="+id, reader, "", "", "", 404)
	call("GET", "/files/history?path=.folio/history", reader, "", "", "", 400)
	call("POST", "/files/history/restore"+query, reader, d, "", "", 403)
	call("POST", "/files/history/restore"+query, writer, "", "", "", 428)
	call("POST", "/files/history/restore"+query, writer, old, "", "", 412)
	if got := call("POST", "/files/history/restore"+query, writer, d, "", "", 200).Header().Get("ETag"); got != old {
		t.Fatal(got)
	}
	rows, total, err := entry.store.HistoryList(name, 0, 1)
	if err != nil || total != 5 || len(rows) != 1 || rows[0].Source != storage.HistoryRestore {
		t.Fatal(rows, total, err)
	}
	for path, expected := range map[string]string{name: "\ufeff原文\r\n", "unrelated.md": "原件不动"} {
		content, err := entry.store.Read(path)
		if err != nil || content.Content != expected {
			t.Fatal(content, err)
		}
	}
}
