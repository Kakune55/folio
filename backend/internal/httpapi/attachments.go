package httpapi

import (
	"context"
	"errors"
	"folio/internal/storage"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"path"
	"time"
)

// 直到确认只有一个文件 part、请求未超限后，存储层才会提交临时文件。
type singleUpload struct {
	part   *multipart.Part
	reader *multipart.Reader
	done   bool
}

func (s *singleUpload) Read(buffer []byte) (int, error) {
	if s.done {
		return 0, io.EOF
	}
	n, err := s.part.Read(buffer)
	if err == io.EOF {
		extra, nextErr := s.reader.NextPart()
		if nextErr == io.EOF {
			s.done = true
			return n, io.EOF
		}
		if extra != nil {
			extra.Close()
		}
		if nextErr != nil {
			return n, nextErr
		}
		return n, errUploadShape
	}
	return n, err
}

var errUploadShape = errors.New("上传请求只能包含一个名为 file 的文件")

func (a *api) registerAttachments(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/files/metadata", a.protect(func(w http.ResponseWriter, r *http.Request) {
		name := r.URL.Query().Get("path")
		var metadata *storage.Metadata
		var err error
		if remote, ok := a.Workspace.(interface {
			MetadataContext(context.Context, string) (*storage.Metadata, error)
		}); ok {
			metadata, err = remote.MetadataContext(r.Context(), name)
		} else {
			metadata, err = a.Workspace.Metadata(name)
		}
		if err != nil {
			storageError(w, err)
			return
		}
		writeJSON(w, 200, metadata)
	}))
	mux.HandleFunc("GET /api/v1/settings", a.protect(func(w http.ResponseWriter, r *http.Request) {
		limits := a.Workspace.Limits()
		writeJSON(w, 200, map[string]any{"limits": map[string]int64{"text": limits.Text, "image": limits.Image, "pdf": limits.PDF, "attachment": limits.Attachment, "imagePixels": limits.ImagePixels}})
	}))
	mux.HandleFunc("GET /api/v1/files/download", a.protect(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Folio-Traffic-Check") == "1" {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		a.serveFile(w, r, false)
	}))
	mux.HandleFunc("GET /api/v1/files/preview", a.protect(func(w http.ResponseWriter, r *http.Request) { a.serveFile(w, r, true) }))
	// 导出在浏览器组装，服务端只做额度检查并提供实际传输的图片。
	mux.HandleFunc("GET /api/v1/exports", a.protect(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))
	mux.HandleFunc("GET /api/v1/exports/image", a.protect(func(w http.ResponseWriter, r *http.Request) { a.serveFile(w, r, true) }))
	mux.HandleFunc("POST /api/v1/uploads", a.protect(func(w http.ResponseWriter, r *http.Request) {
		r.Body = http.MaxBytesReader(w, r.Body, a.Workspace.Limits().Attachment+(64<<10))
		reader, err := r.MultipartReader()
		if err != nil {
			writeError(w, 400, "invalid_request", "需要 multipart/form-data 文件上传", nil)
			return
		}
		part, err := reader.NextPart()
		if err != nil {
			writeError(w, 400, "invalid_request", "上传文件缺失", nil)
			return
		}
		defer part.Close()
		_, parameters, err := mime.ParseMediaType(part.Header.Get("Content-Disposition"))
		name := parameters["filename"]
		if err != nil || parameters["name"] != "file" || name == "" {
			writeError(w, 400, "invalid_request", errUploadShape.Error(), nil)
			return
		}
		metadata, _, err := a.Workspace.UploadConditionalContext(r.Context(), r.URL.Query().Get("directory"), name, &singleUpload{part: part, reader: reader}, r.URL.Query().Get("image") == "true", "", true)
		a.indexChange(r, err, path.Join(r.URL.Query().Get("directory"), name))
		if err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				writeError(w, 413, "too_large", "上传文件超过大小限制", nil)
				return
			}
			if errors.Is(err, errUploadShape) || errors.Is(err, io.ErrUnexpectedEOF) {
				writeError(w, 400, "invalid_request", "上传请求不完整或包含多个文件", nil)
				return
			}
			storageError(w, err)
			return
		}
		writeJSON(w, 201, metadata)
	}))
}
func (a *api) serveFile(w http.ResponseWriter, r *http.Request, preview bool) {
	name := r.URL.Query().Get("path")
	if remote, ok := a.Workspace.(interface {
		OpenTransfer(context.Context, string, bool) (*storage.Transfer, error)
	}); ok {
		transfer, err := remote.OpenTransfer(r.Context(), name, preview)
		if err != nil {
			storageError(w, err)
			return
		}
		setFileHeaders(w, preview, transfer.Metadata)
		modified, _ := time.Parse(time.RFC3339Nano, transfer.Metadata.Mtime)
		serveTransfer(w, r, transfer, modified)
		return
	}
	file, metadata, err := a.Workspace.ReadDownload(name, preview, int64(^uint64(0)>>1)-1)
	if err != nil {
		storageError(w, err)
		return
	}
	defer file.Close()
	setFileHeaders(w, preview, metadata)
	modified, _ := time.Parse(time.RFC3339Nano, metadata.Mtime)
	http.ServeContent(w, r, path.Base(metadata.Path), modified, file)
}

func setFileHeaders(w http.ResponseWriter, preview bool, metadata *storage.Metadata) {
	policy := "default-src 'none'; sandbox; frame-ancestors 'none'"
	if preview && metadata.MediaType == "application/pdf" {
		// 浏览器内置 PDF 阅读器无法在 sandbox 中加载，仅允许同源页面嵌入。
		policy = "default-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"
	}
	w.Header().Set("Content-Security-Policy", policy)
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	disposition := "attachment"
	media := "application/octet-stream"
	if preview {
		disposition = "inline"
		media = metadata.MediaType
	}
	w.Header().Set("Content-Type", media)
	w.Header().Set("Content-Disposition", mime.FormatMediaType(disposition, map[string]string{"filename": path.Base(metadata.Path)}))
}
