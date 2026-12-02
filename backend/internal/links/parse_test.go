package links

import "testing"

func TestParseMarkdown(t *testing.T) {
	body := "\ufeff# 标题\r\n\r\n😀 [文档](../资料/a%20b.md?q=%23#标题 \"说明\")\r" +
		"![图](<./图 片.png> '图')\n\n[id]:\n  <../旧%23文档.md#h>\n\n使用 [id]。\n" +
		"行内 `[no](inline.md) <img src=inline.png>`；<a title='href=wrong' HREF='next.md'>读</a>\n\n" +
		"```markdown\n[bad](fenced.md)\n```\n\n    [bad](indented.md)\n\n> ```\n> [bad](quoted.md)\n> ```\n\n" +
		"<div>\n<!-- <img src=ignored.png> -->\n<img alt=demo src=./image%20one.png>\n</div>\n\n" +
		"[外链](https://example.com) [邮件](mailto:hi@example.com) [锚点](#h) [绝对](/file) [越界](../../bad) [编码越界](%2e%2e/%2e%2e/bad) [保留](../.folio/../secret)\n\n" +
		"[末行](last.md)"
	wants := []struct{ raw, target, kind string }{
		{"../资料/a%20b.md?q=%23#标题", "资料/a b.md", "link"},
		{"./图 片.png", "notes/图 片.png", "image"},
		{"../旧%23文档.md#h", "旧#文档.md", "definition"},
		{"next.md", "notes/next.md", "html-link"},
		{"./image%20one.png", "notes/image one.png", "html-image"},
		{"last.md", "notes/last.md", "link"},
	}
	got := Parse("notes/source.md", body)
	if len(wants) != len(got) {
		t.Fatalf("%+v", got)
	}
	for i, w := range wants {
		l := got[i]
		if l.Raw != w.raw || l.Target != w.target || l.Kind != w.kind || body[l.Start:l.End] != l.Raw {
			t.Errorf("%d: %+v，预期 %+v", i, l, w)
		}
	}
	if l := got[0]; l.Query != "?q=%23" || l.Fragment != "#标题" || l.Line != 3 || l.Column != 9 {
		t.Errorf("%+v", l)
	}
}
