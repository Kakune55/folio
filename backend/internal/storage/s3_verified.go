package storage

import (
	"bytes"
	"context"
	"io"
	"path"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// SHA-256 绑定的下载必须在交付第一个字节前验证完整内容。小文件留在内存，
// 大文件只保留私有只读视图，票据签发等仅需要版本的操作不创建暂存件。
const memorySnapshotLimit = 4 << 20

type stagedDownload struct {
	*io.SectionReader
	release func()
}

func (d *stagedDownload) Close() error { d.release(); return nil }

// 分块校验文本，保留末尾未完成的 UTF-8 字符。不能以可打印的文件头判断整篇可编辑。
type textProbe struct {
	invalid bool
	tail    []byte
}

func (v *textProbe) Write(p []byte) (int, error) {
	n := len(p)
	if v.invalid {
		return n, nil
	}
	if len(v.tail) > 0 {
		for len(p) > 0 && !utf8.FullRune(v.tail) {
			v.tail = append(v.tail, p[0])
			p = p[1:]
		}
		if !utf8.FullRune(v.tail) {
			return n, nil
		}
		v.invalid = !utf8.Valid(v.tail)
		v.tail = v.tail[:0]
	}
	if len(p) > 0 {
		i := len(p) - 1
		for i > 0 && len(p)-i < utf8.UTFMax && !utf8.RuneStart(p[i]) {
			i--
		}
		if !utf8.FullRune(p[i:]) {
			v.tail = append(v.tail, p[i:]...)
			p = p[:i]
		}
		v.invalid = v.invalid || bytes.IndexByte(p, 0) >= 0 || !utf8.Valid(p)
	}
	return n, nil
}
func (v *textProbe) valid() bool { return !v.invalid && len(v.tail) == 0 }

func (r *S3Store) verified(ctx context.Context, prefix, name string, maxBytes int64, keep bool) (*Download, *Metadata, string, error) {
	if err := ValidPath(name, false); err != nil {
		return nil, nil, "", err
	}
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	o, l, err := r.capture(ctx, prefix+name, maxBytes)
	if err != nil {
		return nil, nil, "", err
	}
	var out ReadSeekAtCloser
	var dst io.Writer = io.Discard
	var buf *bytes.Buffer
	if keep {
		if o.Size <= memorySnapshotLimit {
			buf = bytes.NewBuffer(make([]byte, 0, o.Size))
			dst = buf
		} else {
			f, cleanup, e := spool(r.backend.downloads)
			if e != nil {
				return nil, nil, "", e
			}
			dst = f
			out = &stagedDownload{io.NewSectionReader(f, 0, o.Size), sync.OnceFunc(cleanup)}
			defer func() {
				if out != nil {
					out.Close()
				}
			}()
		}
	}
	body, err := r.openPart(ctx, o, 0, o.Size)
	if err != nil {
		return nil, nil, "", err
	}
	defer body.Close()
	text := &textProbe{invalid: o.Size > l.Text}
	// 把文件头也送入摘要和暂存，剩余正文只读一次。
	header := make([]byte, min(o.Size, 512))
	capture := &headerCapture{header: header}
	hash, err := streamDigest(io.MultiWriter(dst, capture, text), body, o.Size)
	if isCode(err, "file_changed") {
		return nil, nil, "", err
	}
	if err != nil {
		return nil, nil, "", s3Error(err, false, false)
	}
	m := objectMetadata(name, o)
	if err = r.classifyHeader(ctx, o, l, header, m); err != nil {
		return nil, nil, "", err
	}
	if m.Viewer == "binary" && text.valid() {
		setTextMetadata(m, strings.ToLower(path.Ext(name)))
	}
	if !keep {
		return nil, m, hash, nil
	}
	if buf != nil {
		out = memoryDownload{bytes.NewReader(buf.Bytes())}
	}
	d := &Download{out, hash}
	out = nil
	return d, m, hash, nil
}

type headerCapture struct{ header []byte }

func (h *headerCapture) Write(p []byte) (int, error) {
	h.header = h.header[copy(h.header, p):]
	return len(p), nil
}

func (r *S3Store) DownloadInfo(ctx context.Context, name string, maxBytes int64) (*Metadata, string, error) {
	_, m, rev, err := r.verified(ctx, "", name, maxBytes, false)
	return m, rev, err
}
func (r *S3Store) ReadDownloadContext(ctx context.Context, name string, preview bool, maxBytes int64) (*Download, *Metadata, error) {
	d, m, _, err := r.verified(ctx, "", name, maxBytes, true)
	if err != nil {
		return nil, nil, err
	}
	if preview && m.Viewer != "image" && m.Viewer != "pdf" {
		d.Close()
		return nil, nil, fail("preview_unavailable")
	}
	return d, m, nil
}
func (r *S3Store) ReadDownload(name string, preview bool, maxBytes int64) (*Download, *Metadata, error) {
	return r.ReadDownloadContext(context.Background(), name, preview, maxBytes)
}

// OpenShared 的快照目录和条目只能由已授权的分享清单提供。实时分享绑定一次请求的对象版本；
// 快照始终先核对清单中的内容摘要，即使只请求一个片段也不能跳过核验。
func (r *S3Store) OpenShared(ctx context.Context, snapshot string, file BundleFile, action string) (*Transfer, error) {
	if snapshot == "" {
		return r.describe(ctx, file.Path, action == "preview", action != "download", BundleLimit)
	}
	if err := snapshotName(snapshot); err != nil {
		return nil, err
	}
	if file.Revision == "" {
		return nil, fail("revision_conflict")
	}
	d, m, rev, err := r.verified(ctx, ".folio/shares/"+snapshot+"/", file.Path, BundleLimit, action != "metadata")
	if err != nil {
		return nil, err
	}
	if rev != file.Revision {
		if d != nil {
			d.Close()
		}
		return nil, fail("revision_conflict")
	}
	t := &Transfer{Metadata: m}
	if d != nil {
		t.release = d.Close
		t.Open = func(offset, size int64) (io.ReadCloser, error) {
			if offset < 0 || size < 0 || offset > m.Size || size > m.Size-offset {
				return nil, fail("file_changed")
			}
			return io.NopCloser(io.NewSectionReader(d, offset, size)), nil
		}
	}
	return t, nil
}
