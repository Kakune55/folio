// Package s3test 提供仅用于自动化验证的 S3 HTTP 协议模拟器，不代表真实云服务验收。
package s3test

import (
	"bufio"
	"bytes"
	"crypto/md5"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Object struct {
	Data  []byte
	ETag  string
	Mtime time.Time
}
type Server struct {
	Mu                                    sync.Mutex
	Objects                               map[string]Object
	FailDelete                            string
	FailPut                               string
	IgnoreConditions                      bool
	IgnoreCopyConditions                  bool
	Copies                                int
	Pages                                 int
	GetBytes                              int64
	Uploads                               map[string]map[int]Object
	Started, Aborted, Completed, FailPart int
	IgnoreComplete, LostComplete          bool
}

func (f *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.Mu.Lock()
	defer f.Mu.Unlock()
	key := strings.TrimPrefix(r.URL.Path, "/bucket/")
	fail := func(status int, code string) {
		w.Header().Set("Content-Type", "application/xml")
		w.WriteHeader(status)
		fmt.Fprintf(w, "<Error><Code>%s</Code></Error>", code)
	}
	if r.URL.Query().Get("list-type") == "2" {
		prefix := r.URL.Query().Get("prefix")
		var keys []string
		delimiter := r.URL.Query().Get("delimiter")
		common := map[string]bool{}
		for k := range f.Objects {
			if strings.HasPrefix(k, prefix) {
				if delimiter == "/" {
					if i := strings.IndexByte(k[len(prefix):], '/'); i >= 0 {
						k = k[:len(prefix)+i+1]
						if common[k] {
							continue
						}
						common[k] = true
					}
				}
				keys = append(keys, k)
			}
		}
		sort.Strings(keys)
		offset, _ := strconv.Atoi(r.URL.Query().Get("continuation-token"))
		page := 2
		if r.URL.Query().Get("max-keys") == "1" {
			page = 1
		}
		end := min(offset+page, len(keys))
		if offset > end {
			fail(400, "InvalidArgument")
			return
		}
		f.Pages++
		type item struct {
			Key          string
			ETag         string
			Size         int
			LastModified string
		}
		type group struct{ Prefix string }
		out := struct {
			CommonPrefixes        []group
			XMLName               xml.Name `xml:"ListBucketResult"`
			IsTruncated           bool
			NextContinuationToken string `xml:",omitempty"`
			Contents              []item
		}{IsTruncated: end < len(keys)}
		if out.IsTruncated {
			out.NextContinuationToken = strconv.Itoa(end)
		}
		for _, k := range keys[offset:end] {
			if common[k] {
				out.CommonPrefixes = append(out.CommonPrefixes, group{k})
				continue
			}
			o := f.Objects[k]
			out.Contents = append(out.Contents, item{k, o.ETag, len(o.Data), o.Mtime.Format(time.RFC3339)})
		}
		w.Header().Set("Content-Type", "application/xml")
		xml.NewEncoder(w).Encode(out)
		return
	}
	old, exists := f.Objects[key]
	q := r.URL.Query()
	if q.Has("uploads") && r.Method == "POST" {
		f.Started++
		id := strconv.Itoa(f.Started)
		if f.Uploads == nil {
			f.Uploads = map[string]map[int]Object{}
		}
		f.Uploads[key+":"+id] = map[int]Object{}
		fmt.Fprintf(w, "<InitiateMultipartUploadResult><UploadId>%s</UploadId></InitiateMultipartUploadResult>", id)
		return
	}
	if id := q.Get("uploadId"); id != "" {
		name := key + ":" + id
		parts := f.Uploads[name]
		if parts == nil {
			fail(404, "NoSuchUpload")
			return
		}
		switch r.Method {
		case "DELETE":
			delete(f.Uploads, name)
			f.Aborted++
			w.WriteHeader(204)
		case "PUT":
			i, _ := strconv.Atoi(q.Get("partNumber"))
			body, e := io.ReadAll(r.Body)
			if e != nil || i == f.FailPart {
				fail(500, "InternalError")
				return
			}
			if fmt.Sprintf("%x", sha256.Sum256(body)) != r.Header.Get("X-Amz-Content-Sha256") {
				fail(400, "BadDigest")
				return
			}
			tag := fmt.Sprintf(`"%x"`, md5.Sum(body))
			parts[i] = Object{Data: body, ETag: tag}
			w.Header().Set("ETag", tag)
		case "POST":
			if !f.IgnoreComplete && (r.Header.Get("If-None-Match") == "*" && exists || r.Header.Get("If-Match") != "" && r.Header.Get("If-Match") != old.ETag) {
				fail(412, "PreconditionFailed")
				return
			}
			var in struct {
				Part []struct {
					PartNumber int
					ETag       string
				}
			}
			if xml.NewDecoder(r.Body).Decode(&in) != nil || len(in.Part) != len(parts) {
				fail(400, "InvalidPart")
				return
			}
			var body []byte
			for i, p := range in.Part {
				part := parts[i+1]
				if p.PartNumber != i+1 || strings.Trim(p.ETag, `"`) != strings.Trim(part.ETag, `"`) {
					fail(400, "InvalidPart")
					return
				}
				body = append(body, part.Data...)
			}
			tag := fmt.Sprintf(`"%x-%d"`, md5.Sum(body), len(parts))
			f.Objects[key] = Object{body, tag, time.Now().UTC().Truncate(time.Second)}
			delete(f.Uploads, name)
			f.Completed++
			if f.LostComplete {
				fail(500, "InternalError")
				return
			}
			fmt.Fprintf(w, "<CompleteMultipartUploadResult><Bucket>bucket</Bucket><ETag>%s</ETag></CompleteMultipartUploadResult>", tag)
		}
		return
	}
	switch r.Method {
	case "PUT":
		if f.FailPut != "" && strings.Contains(key, f.FailPut) {
			fail(500, "InternalError")
			return
		}
		if src := r.Header.Get("X-Amz-Copy-Source"); src != "" {
			name, e := url.PathUnescape(strings.TrimPrefix(src, "bucket/"))
			o, ok := f.Objects[name]
			if e != nil || !ok {
				fail(404, "NoSuchKey")
				return
			}
			if !f.IgnoreCopyConditions && (r.Header.Get("X-Amz-Copy-Source-If-Match") != o.ETag || exists && r.Header.Get("If-None-Match") == "*") {
				fail(412, "PreconditionFailed")
				return
			}
			f.Copies++
			o.Data = bytes.Clone(o.Data)
			f.Objects[key] = o
			fmt.Fprintf(w, "<CopyObjectResult><ETag>%s</ETag></CopyObjectResult>", o.ETag)
			return
		}
		if !f.IgnoreConditions && (r.Header.Get("If-None-Match") == "*" && exists || r.Header.Get("If-Match") != "" && (!exists || r.Header.Get("If-Match") != old.ETag)) {
			fail(412, "PreconditionFailed")
			return
		}
		body, err := io.ReadAll(r.Body)
		if err != nil {
			fail(500, "InternalError")
			return
		}
		if strings.Contains(r.Header.Get("Content-Encoding"), "aws-chunked") {
			decoded, e := decodeAWSChunks(body)
			if e != nil {
				fail(400, "InvalidRequest")
				return
			}
			body = decoded
		}
		sum := md5.Sum(body)
		tag := "\"" + hex.EncodeToString(sum[:]) + "\""
		f.Objects[key] = Object{body, tag, time.Now().UTC().Truncate(time.Second)}
		w.Header().Set("ETag", tag)
	case "GET", "HEAD":
		if !exists {
			fail(404, "NoSuchKey")
			return
		}
		if tag := r.Header.Get("If-Match"); tag != "" && tag != old.ETag {
			fail(412, "PreconditionFailed")
			return
		}
		w.Header().Set("ETag", old.ETag)
		w.Header().Set("Content-Length", strconv.Itoa(len(old.Data)))
		w.Header().Set("Last-Modified", old.Mtime.Format(http.TimeFormat))
		sum := sha256.Sum256(old.Data)
		w.Header().Set("x-amz-checksum-sha256", base64.StdEncoding.EncodeToString(sum[:]))
		if r.Method == "GET" {
			data := old.Data
			if value := r.Header.Get("Range"); value != "" {
				var start, end int
				if n, _ := fmt.Sscanf(value, "bytes=%d-%d", &start, &end); n != 2 || start < 0 || start > end || end >= len(data) {
					w.WriteHeader(416)
					return
				}
				w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, len(data)))
				data = data[start : end+1]
				w.Header().Set("Content-Length", strconv.Itoa(len(data)))
				w.WriteHeader(206)
			}
			f.GetBytes += int64(len(data))
			w.Write(data)
		}
	case "DELETE":
		if f.FailDelete != "" && strings.Contains(key, f.FailDelete) {
			fail(500, "InternalError")
			return
		}
		if !f.IgnoreConditions && exists && r.Header.Get("If-Match") != "" && r.Header.Get("If-Match") != old.ETag {
			fail(412, "PreconditionFailed")
			return
		}
		delete(f.Objects, key)
		w.WriteHeader(204)
	default:
		fail(400, "InvalidRequest")
	}
}

// SDK 使用 HTTP 签名流时，模拟器解码 S3 应用层分块；不把分块签名当成对象正文。
func decodeAWSChunks(data []byte) ([]byte, error) {
	reader := bufio.NewReader(bytes.NewReader(data))
	var decoded bytes.Buffer
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			return nil, err
		}
		part := strings.SplitN(strings.TrimSpace(line), ";", 2)[0]
		size, err := strconv.ParseInt(part, 16, 64)
		if err != nil || size < 0 || size > 1<<30 {
			return nil, fmt.Errorf("分块长度无效")
		}
		if size == 0 {
			return decoded.Bytes(), nil
		}
		if _, err = io.CopyN(&decoded, reader, size); err != nil {
			return nil, err
		}
		var end [2]byte
		if _, err = io.ReadFull(reader, end[:]); err != nil || string(end[:]) != "\r\n" {
			return nil, fmt.Errorf("分块结束符无效")
		}
	}
}
