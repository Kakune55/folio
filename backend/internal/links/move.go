package links

import (
	"errors"
	"net/url"
	"path"
	"regexp"
	"strings"
	"unicode"
)

var escapedByte = regexp.MustCompile(`%[0-9A-Fa-f]{2}`)

type Edit struct {
	Old        string `json:"old"`
	New        string `json:"new"`
	Line       int    `json:"line"`
	Reason     string `json:"reason,omitempty"`
	start, end int
}

func Remap(name, from, to string) string {
	if name == from || strings.HasPrefix(name, from+"/") {
		return to + name[len(from):]
	}
	return name
}

// Changes 先按原路径解释链接，然后同时重映射源与目标。
func Changes(source, body, from, to string) []Edit {
	var result []Edit
	newSource := Remap(source, from, to)
	for _, link := range Parse(source, body) {
		newTarget := Remap(link.Target, from, to)
		if path.Dir(source) == path.Dir(newSource) && link.Target == newTarget {
			continue
		}
		if target, _, _, ok := Resolve(newSource, link.Raw, link.Kind); ok && target == newTarget {
			continue
		}
		// 预览只持有目标文本，不能让一个短切片留住整份正文。
		edit := Edit{Old: strings.Clone(link.Raw), Line: link.Line, start: link.Start, end: link.End}
		if strings.HasPrefix(link.Kind, "html-") {
			edit.Reason = "HTML 链接仅识别，不改写"
		} else {
			edit.New = rewrite(body, link, newSource, newTarget)
			if edit.New == "" {
				edit.Reason = "无法安全保留链接写法"
			}
		}
		result = append(result, edit)
	}
	return result
}

func rewrite(body string, link Link, source, target string) string {
	oldPath := strings.TrimSuffix(strings.TrimSuffix(link.Raw, link.Fragment), link.Query)
	newPath := relative(path.Dir(source), target)
	if strings.HasPrefix(oldPath, "./") && newPath != "." {
		newPath = "./" + newPath
	}
	if strings.HasSuffix(oldPath, "/") || strings.HasPrefix(oldPath, "./") && newPath == "." {
		newPath += "/"
	}
	// 同样的末尾路径段复用原字面形式（包括混合 URL 编码和大小写）。
	oldParts := strings.Split(oldPath, "/")
	parts := strings.Split(newPath, "/")
	encoded := escapedByte.MatchString(oldPath)
	var lower, upper bool
	for _, seq := range escapedByte.FindAllString(oldPath, -1) {
		lower = lower || seq != strings.ToUpper(seq)
		upper = upper || seq != strings.ToLower(seq)
	}
	for i, part := range parts {
		if j := len(oldParts) - len(parts) + i; j >= 0 && part != ".." && part != "." && part != "" {
			if name, _, _, ok := Resolve("root.md", oldParts[j], link.Kind); ok && name == part && !strings.Contains(name, "/") {
				parts[i] = oldParts[j]
				continue
			}
		}
		if encoded {
			parts[i] = url.PathEscape(part)
			if lower && !upper {
				parts[i] = escapedByte.ReplaceAllStringFunc(parts[i], strings.ToLower)
			}
		} else {
			// 这些字符即使放在尖括号内也有 URL／Markdown 含义。
			parts[i] = strings.NewReplacer("%", "%25", "#", "%23", "&", "\\&").Replace(part)
		}
	}
	newPath = strings.Join(parts, "/")
	if got, _, _, ok := Resolve(source, newPath, link.Kind); !ok || got != target {
		return ""
	}
	angled := link.Start > 0 && link.End < len(body) && body[link.Start-1] == '<' && body[link.End] == '>'
	raw := newPath + link.Query + link.Fragment
	wrap := false
	if !angled && strings.IndexFunc(raw, unicode.IsSpace) >= 0 {
		// 不改写原查询或片段来凑出合法的尖括号语法。
		if strings.ContainsAny(raw, "<>\r\n") || strings.HasSuffix(raw, "\\") {
			return ""
		}
		wrap = true
	} else if !angled && strings.ContainsAny(newPath, "()") {
		var escaped strings.Builder
		for i := 0; i < len(newPath); i++ {
			c := newPath[i]
			if c == '\\' && i+1 < len(newPath) {
				escaped.WriteString(newPath[i : i+2])
				i++
				continue
			}
			if c == '(' || c == ')' {
				escaped.WriteByte('\\')
			}
			escaped.WriteByte(c)
		}
		raw = escaped.String() + link.Query + link.Fragment
	}
	// 重新解析候选，防止查询或片段中的特殊字符让目标提前闭合。
	check := raw
	if angled || wrap {
		check = "<" + check + ">"
	}
	if link.Kind == "definition" {
		check = "[ref]: " + check
	} else {
		check = "[ref](" + check + ")"
	}
	parsed := Parse(path.Join(path.Dir(source), "check.md"), check)
	if len(parsed) != 1 || parsed[0].Raw != raw || parsed[0].Target != target || parsed[0].Query != link.Query || parsed[0].Fragment != link.Fragment {
		return ""
	}
	if wrap {
		return "<" + raw + ">"
	}
	return raw
}

func relative(dir, target string) string {
	var a, b []string
	if dir != "." {
		a = strings.Split(dir, "/")
	}
	if target != "" {
		b = strings.Split(target, "/")
	}
	for len(a) > 0 && len(b) > 0 && a[0] == b[0] {
		a, b = a[1:], b[1:]
	}
	if len(a)+len(b) == 0 {
		return "."
	}
	return strings.TrimSuffix(strings.Repeat("../", len(a))+strings.Join(b, "/"), "/")
}

func Apply(body string, edits []Edit) (string, error) {
	var out strings.Builder
	last := 0
	for _, edit := range edits {
		if edit.Reason != "" {
			continue
		}
		if edit.start < last || edit.end > len(body) || edit.start >= edit.end || body[edit.start:edit.end] != edit.Old || edit.New == "" {
			return "", errors.New("链接字节范围与当前正文不一致")
		}
		out.WriteString(body[last:edit.start])
		out.WriteString(edit.New)
		last = edit.end
	}
	out.WriteString(body[last:])
	return out.String(), nil
}
