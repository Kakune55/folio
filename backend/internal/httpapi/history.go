package httpapi

import (
	"folio/internal/storage"
	"net/http"
	"time"
)

func saveSource(r *http.Request) storage.HistorySource {
	if r.Header.Get("Authorization") == "" {
		switch source := storage.HistorySource(r.Header.Get("X-Folio-Save-Source")); source {
		case storage.HistoryManual, storage.HistoryAuto, storage.HistoryRestore:
			return source
		}
	}
	return storage.HistoryAPI
}

func (a *api) registerHistory(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/files/history", a.protect(func(w http.ResponseWriter, r *http.Request) {
		offset, limit, ok := pagination(w, r)
		if !ok {
			return
		}
		entries, total, err := a.Workspace.HistoryList(r.URL.Query().Get("path"), offset, limit)
		if err != nil {
			storageError(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"entries": entries, "total": total, "offset": offset, "limit": limit})
	}))
	mux.HandleFunc("GET /api/v1/files/history/content", a.protect(func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		entry, err := a.Workspace.ReadHistory(query.Get("path"), query.Get("id"))
		if err != nil {
			storageError(w, err)
			return
		}
		writeJSON(w, 200, entry)
	}))
	mux.HandleFunc("POST /api/v1/files/history/restore", a.protect(func(w http.ResponseWriter, r *http.Request) {
		revision, ok := precondition(w, r)
		if !ok {
			return
		}
		query := r.URL.Query()
		name := query.Get("path")
		updated, err := a.Workspace.RestoreHistory(name, query.Get("id"), revision)
		a.indexChange(r, err, name)
		if err != nil {
			storageError(w, err)
			return
		}
		w.Header().Set("ETag", `"`+updated+`"`)
		writeJSON(w, 200, map[string]string{"path": name, "revision": updated, "savedAt": time.Now().UTC().Format(time.RFC3339Nano)})
	}))
}
