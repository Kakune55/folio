package links

import (
	"bytes"
	"html"
	"net/url"
	"path"
	"sort"
	"strings"
	"unicode/utf8"

	"folio/internal/storage"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
	htmltoken "golang.org/x/net/html"
)

type Link struct {
	Source   string `json:"source"`
	Target   string `json:"target"`
	Query    string `json:"query"`
	Fragment string `json:"fragment"`
	Start    int    `json:"start"`
	End      int    `json:"end"`
	Kind     string `json:"kind"`
	Raw      string `json:"raw"`
	Line     int    `json:"line"`
	Column   int    `json:"column"`
	Excerpt  string `json:"excerpt"`
}

func Markdown(name string) bool {
	ext := strings.ToLower(path.Ext(name))
	return ext == ".md" || ext == ".markdown"
}

func Attachment(name string) bool {
	switch strings.ToLower(path.Ext(name)) {
	case ".md", ".markdown", ".csv", ".tsv", ".dsv":
		return false
	}
	return true
}

var markdown = goldmark.New(goldmark.WithExtensions(extension.GFM))

func Parse(name, body string) []Link {
	if !Markdown(name) || body == "" {
		return nil
	}
	// 去掉解析用 BOM，保留原换行字节数；补末行 LF 让 Goldmark 不必为常规末行复制段。
	bom := len(body) - len(strings.TrimPrefix(body, "\ufeff"))
	src := []byte(body[bom:] + "\n")
	for i := range src[:len(src)-1] {
		if src[i] == '\r' && (i+1 == len(src)-1 || src[i+1] != '\n') {
			src[i] = '\n'
		}
	}
	var found []Link
	add := func(start, length int, kind string) {
		start += bom
		end := start + length
		if length <= 0 || start < bom || end > len(body) || length > 8192 {
			return
		}
		raw := body[start:end]
		target, query, fragment, ok := Resolve(name, raw, kind)
		if ok {
			found = append(found, Link{Source: name, Target: target, Query: query, Fragment: fragment, Start: start, End: end, Kind: kind, Raw: raw})
		}
	}
	destination := func(raw []byte, kind string) {
		// Goldmark 的目标通常是输入切片。用容量导出候选偏移，再核对地址；
		// 对复制过且不能验证偏移的目标保守跳过，绝不用文本搜索猜测改写位置。
		start := cap(src) - cap(raw)
		if len(raw) > 0 && start >= 0 && start < len(src) && &raw[0] == &src[start] {
			add(start, len(raw), kind)
		}
	}
	scanHTML := func(segments *text.Segments) {
		var b bytes.Buffer
		var offsets []int
		for i := range segments.Len() {
			seg := segments.At(i)
			offsets = append(offsets, seg.Start-b.Len())
			b.Write(src[seg.Start:seg.Stop])
		}
		for _, attr := range htmlLinks(b.Bytes()) {
			// 将连续原文内的属性值映射回 Markdown（不跨引用／列表前缀）。
			base := 0
			for i := range segments.Len() {
				seg := segments.At(i)
				end := base + seg.Stop - seg.Start
				if attr.start >= base && attr.end <= end {
					add(attr.start+offsets[i], attr.end-attr.start, attr.kind)
					break
				}
				base = end
			}
		}
	}
	_ = ast.Walk(markdown.Parser().Parse(text.NewReader(src)), func(node ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		switch n := node.(type) {
		case *ast.Link:
			if n.Reference == nil {
				destination(n.Destination, "link")
			}
		case *ast.Image:
			if n.Reference == nil {
				destination(n.Destination, "image")
			}
		case *ast.LinkReferenceDefinition:
			destination(n.Destination, "definition")
		case *ast.RawHTML:
			scanHTML(n.Segments)
		case *ast.HTMLBlock:
			scanHTML(n.Lines())
		}
		return ast.WalkContinue, nil
	})
	sort.Slice(found, func(i, j int) bool { return found[i].Start < found[j].Start })
	line, lineStart, lineEnd, columnAt, column := 1, 0, nextLine(src, 0), 0, 1
	for i := range found {
		link := &found[i]
		offset := link.Start - bom
		for offset >= lineEnd && lineEnd < len(src) {
			line++
			lineStart, lineEnd = lineEnd, nextLine(src, lineEnd)
			columnAt, column = lineStart, 1
		}
		for columnAt < offset {
			r, size := utf8.DecodeRune(src[columnAt:offset])
			columnAt += size
			column++
			if r > 0xffff {
				column++
			}
		}
		link.Line, link.Column = line, column
		start := max(lineStart, offset-60)
		for !utf8.RuneStart(src[start]) {
			start++
		}
		end := min(lineEnd, start+240)
		for end < lineEnd && !utf8.RuneStart(src[end]) {
			end++
		}
		link.Excerpt = strings.TrimSpace(string(src[start:end]))
	}
	return found
}

func nextLine(src []byte, start int) int {
	if n := bytes.IndexByte(src[start:], '\n'); n >= 0 {
		return start + n + 1
	}
	return len(src)
}

// Query 和 Fragment 含原分隔符；先拆再解码，避免把文件名中的 %23 当成锚点。
func Resolve(source, raw, kind string) (target, query, fragment string, ok bool) {
	name := raw
	if i := strings.IndexByte(name, '#'); i >= 0 {
		name, fragment = name[:i], name[i:]
	}
	if i := strings.IndexByte(name, '?'); i >= 0 {
		name, query = name[:i], name[i:]
	}
	if strings.HasPrefix(kind, "html-") {
		name = html.UnescapeString(name)
	} else {
		name = string(util.UnescapePunctuations([]byte(name)))
		name = string(util.ResolveNumericReferences(util.ResolveEntityNames([]byte(name))))
	}
	name, err := url.PathUnescape(name)
	if err != nil || name == "" || strings.HasPrefix(name, "/") || strings.ContainsAny(name, ":\\") {
		return "", "", "", false
	}
	// 拒绝任何越过根目录的中间步骤，以及不可访问的保留路径段。
	depth := 0
	if dir := path.Dir(source); dir != "." {
		depth = strings.Count(dir, "/") + 1
	}
	for part := range strings.SplitSeq(name, "/") {
		switch part {
		case ".", "":
		case "..":
			depth--
			if depth < 0 {
				return "", "", "", false
			}
		default:
			if storage.ValidPath(part, false) != nil {
				return "", "", "", false
			}
			depth++
		}
	}
	target = path.Join(path.Dir(source), name)
	if target == "." {
		target = ""
	}
	return target, query, fragment, storage.ValidPath(target, true) == nil
}

type htmlLink struct {
	start, end int
	kind       string
}

func htmlLinks(src []byte) []htmlLink {
	z := htmltoken.NewTokenizer(bytes.NewReader(src))
	var result []htmlLink
	for offset := 0; ; {
		tok := z.Next()
		if tok == htmltoken.ErrorToken {
			return result
		}
		raw := z.Raw()
		if tok == htmltoken.StartTagToken || tok == htmltoken.SelfClosingTagToken {
			// Tokenizer 排除注释／脚本；只为真实 a/img 起始标签映射原始属性值。
			if i, j, kind := htmlValue(raw); kind != "" {
				result = append(result, htmlLink{offset + i, offset + j, kind})
			}
		}
		offset += len(raw)
	}
}

func htmlValue(raw []byte) (int, int, string) {
	space := func(b byte) bool { return strings.IndexByte(" \t\n\r\f", b) >= 0 }
	i := 1
	for i < len(raw) && !space(raw[i]) && raw[i] != '/' && raw[i] != '>' {
		i++
	}
	var wanted, kind string
	switch strings.ToLower(string(raw[1:i])) {
	case "a":
		wanted, kind = "href", "html-link"
	case "img":
		wanted, kind = "src", "html-image"
	default:
		return 0, 0, ""
	}
	for i < len(raw) && raw[i] != '>' {
		if space(raw[i]) || raw[i] == '/' {
			i++
			continue
		}
		start := i
		i++
		for i < len(raw) && !space(raw[i]) && !strings.ContainsRune("=()/>", rune(raw[i])) {
			i++
		}
		attr := strings.EqualFold(string(raw[start:i]), wanted)
		for i < len(raw) && space(raw[i]) {
			i++
		}
		if i >= len(raw) || raw[i] != '=' {
			if attr {
				break
			}
			continue
		}
		i++
		for i < len(raw) && space(raw[i]) {
			i++
		}
		if i >= len(raw) {
			break
		}
		quote := raw[i]
		if quote == '\'' || quote == '"' {
			i++
			start = i
			for i < len(raw) && raw[i] != quote {
				i++
			}
			if attr {
				return start, i, kind
			}
			i++
		} else {
			start = i
			for i < len(raw) && !space(raw[i]) && raw[i] != '>' {
				i++
			}
			if attr {
				return start, i, kind
			}
		}
	}
	return 0, 0, ""
}
