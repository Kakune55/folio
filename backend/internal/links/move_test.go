package links

import "testing"

func TestMoveRewritesOnlyDestinationBytes(t *testing.T) {
	old := "\ufeff# 标题\r\n\r\n[旧](<./a b.md?x=1#节> '标题')\r![照片](./a%20b.md)\n\n[id]: <a b.md#h>\r\n\r\n`[留](./a%20b.md)`\r\n<img src=./a%20b.md>"
	want := "\ufeff# 标题\r\n\r\n[旧](<./新 名.md?x=1#节> '标题')\r![照片](./%E6%96%B0%20%E5%90%8D.md)\n\n[id]: <新 名.md#h>\r\n\r\n`[留](./a%20b.md)`\r\n<img src=./a%20b.md>"
	edits := Changes("source.md", old, "a b.md", "新 名.md")
	if len(edits) != 4 || edits[3].Reason == "" {
		t.Fatalf("%+v", edits)
	}
	got, err := Apply(old, edits)
	if err != nil || got != want {
		t.Fatalf("%q\n%v", got, err)
	}
	if _, err := Apply("X"+old, edits); err == nil {
		t.Fatal("拒绝使用错误的字节范围")
	}
}

func TestFolderMoveMapsSourcesAndTargets(t *testing.T) {
	tests := []struct{ source, before, after string }{
		{"index.md", "[子](old/deep/n.md) [旧前缀](older/else.md)", "[子](new/nest/deep/n.md) [旧前缀](older/else.md)"},
		{"old/deep/n.md", "[内部](../asset.png) [外部](../../index.md)", "[内部](../asset.png) [外部](../../../index.md)"},
	}
	for _, tc := range tests {
		edits := Changes(tc.source, tc.before, "old", "new/nest")
		if got, err := Apply(tc.before, edits); err != nil || got != tc.after {
			t.Errorf("%s: %q %v (%+v)", tc.source, got, err, edits)
		}
	}
}

func TestMoveOwnRelativeLinks(t *testing.T) {
	old := "[同级](./peer.md) [父级](../base.md) [自身](note.md#h) [带空格](asset.png)"
	want := "[同级](./../../old/peer.md) [父级](../../base.md) [自身](renamed.md#h) [带空格](../../old/asset.png)"
	got, err := Apply(old, Changes("old/note.md", old, "old/note.md", "new/deep/renamed.md"))
	if err != nil || got != want {
		t.Fatalf("%q %v", got, err)
	}
}

func TestMoveKeepsEscapedSuffixAndLowercaseEncoding(t *testing.T) {
	old := `[括号](old/文\(档\).md) [编码](old/%e4%b8%80.md)`
	to := "新 文件"
	got, err := Apply(old, Changes("index.md", old, "old", to))
	want := `[括号](<新 文件/文\(档\).md>) [编码](%e6%96%b0%20%e6%96%87%e4%bb%b6/%e4%b8%80.md)`
	if err != nil || got != want {
		t.Fatalf("%q %v", got, err)
	}
	parsed := Parse("index.md", got)
	if len(parsed) != 2 || parsed[0].Target != to+"/文(档).md" || parsed[1].Target != to+"/一.md" {
		t.Fatalf("%+v", parsed)
	}
}
