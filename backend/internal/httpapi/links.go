package httpapi

import (
	"context"
	"folio/internal/storage"
	"net/http"
	"time"
)

func (a *api) registerLinks(mux *http.ServeMux) {
	for _, kind := range []string{"backlinks", "broken", "unreferenced"} {
		mux.HandleFunc("GET /api/v1/links/"+kind, a.protect(func(w http.ResponseWriter, r *http.Request) {
			if a.Search == nil {
				writeError(w, 503, "index_unavailable", "链接索引暂时不可用", nil)
				return
			}
			name := r.URL.Query().Get("path")
			if kind != "unreferenced" {
				if err := storage.ValidPath(name, kind == "broken"); err != nil {
					storageError(w, err)
					return
				}
			}
			offset, limit, ok := pagination(w, r)
			if !ok {
				return
			}
			ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
			defer cancel()
			var result any
			var err error
			switch kind {
			case "backlinks":
				result, err = a.Search.Backlinks(ctx, name, offset, min(limit, 200))
			case "broken":
				result, err = a.Search.BrokenLinks(ctx, name, offset, min(limit, 200))
			case "unreferenced":
				result, err = a.Search.UnreferencedAttachments(ctx, offset, min(limit, 200))
			}
			if err != nil {
				writeError(w, 503, "index_unavailable", "链接索引暂时不可用，请重试或重建", nil)
				return
			}
			writeJSON(w, 200, result)
		}))
	}
}
