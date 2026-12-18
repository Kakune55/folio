package httpapi

import (
	"io"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"

	"folio/internal/storage"
)

// ServeContent 负责条件请求、范围解析和 416。等它确定响应区间后再打开上游，
// 确保 HEAD/304 不读正文、版本冲突可在发出成功状态前报告。
func serveTransfer(w http.ResponseWriter, r *http.Request, t *storage.Transfer) {
	m := t.Metadata
	modified, _ := time.Parse(time.RFC3339Nano, m.Mtime)
	source := &transferSource{transfer: t}
	section := io.NewSectionReader(source, 0, m.Size)
	// 多段响应由 ServeContent 在另一协程逐段读取，不共用单段游标。
	if r.Method != http.MethodHead && !strings.Contains(r.Header.Get("Range"), ",") {
		response := &transferResponse{ResponseWriter: w, source: source, section: section}
		defer func() {
			if source.body != nil {
				source.body.Close()
			}
		}()
		w = response
	}
	http.ServeContent(w, r, path.Base(m.Path), modified, section)
}

type transferResponse struct {
	http.ResponseWriter
	source  *transferSource
	section *io.SectionReader
}

func (w *transferResponse) WriteHeader(status int) {
	if status != http.StatusOK && status != http.StatusPartialContent {
		w.ResponseWriter.WriteHeader(status)
		return
	}
	size, err := strconv.ParseInt(w.Header().Get("Content-Length"), 10, 64)
	if err != nil && status == http.StatusOK {
		size = w.source.transfer.Metadata.Size
	}
	offset, _ := w.section.Seek(0, io.SeekCurrent)
	if size > 0 {
		body, err := w.source.transfer.Open(offset, size)
		if err != nil {
			w.source.err = err
			for _, k := range []string{"Content-Length", "Content-Range", "Content-Disposition", "Content-Type", "Last-Modified", "Accept-Ranges"} {
				w.Header().Del(k)
			}
			storageError(w.ResponseWriter, err)
			return
		}
		w.source.body = body
		w.source.left = size
	}
	w.ResponseWriter.WriteHeader(status)
}

type transferSource struct {
	transfer *storage.Transfer
	body     io.ReadCloser
	left     int64
	err      error
}

func (s *transferSource) ReadAt(p []byte, off int64) (int, error) {
	if s.err != nil {
		return 0, s.err
	}
	body := s.body
	if body == nil {
		var err error
		body, err = s.transfer.Open(off, int64(len(p)))
		if err != nil {
			return 0, err
		}
		defer body.Close()
	} else {
		s.left -= int64(len(p))
	}
	// 校验失败时不交付最后一块，让客户端能识别截断，不能把错误拼进文件。
	// ReadFull 会吞掉与最后一批数据一起返回的校验错误。
	for done := 0; done < len(p); {
		n, err := body.Read(p[done:])
		done += n
		if err == io.EOF && done == len(p) && s.left == 0 {
			return done, nil
		}
		if err != nil || n == 0 {
			return 0, io.ErrUnexpectedEOF
		}
	}
	if s.left == 0 {
		var extra [1]byte
		if n, err := body.Read(extra[:]); n != 0 || err != io.EOF {
			return 0, io.ErrUnexpectedEOF
		}
	}
	return len(p), nil
}
