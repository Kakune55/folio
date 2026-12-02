package storage

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestTableMetadata(t *testing.T) {
	s, root := testStore(t)
	for _, tc := range []struct{ path, body, viewer, media string }{
		{"表.CsV", "\ufeff数量,名称\r\n1,甲", "table", "text/csv"},
		{"表.tsv", "%PDF-表头\t乙", "table", "text/tab-separated-values"},
		{"表.TaB", "甲\t乙", "table", "text/tab-separated-values"},
		{"表.psv", "%PDF-表头|乙", "table", "text/plain"},
		{"表.ssv", "名称;数量\n甲;1,5", "table", "text/plain"},
		{"表.dsv", "字段^值", "table", "text/plain"},
		{"表.txt", "字段|值", "text", "text/plain"},
		{"空.csv", "", "table", "text/csv"},
		{"无效.csv", "\xff", "binary", "application/octet-stream"},
		{"二进制.tsv", "a\x00b", "binary", "application/octet-stream"},
		{"二进制.dsv", "a\x00b", "binary", "application/octet-stream"},
	} {
		t.Run(tc.path, func(t *testing.T) {
			if err := os.WriteFile(filepath.Join(root, tc.path), []byte(tc.body), 0600); err != nil {
				t.Fatal(err)
			}
			local, err := s.Metadata(tc.path)
			if err != nil {
				t.Fatal(err)
			}
			object, err := metadataBytes(tc.path, []byte(tc.body), time.Time{}, DefaultLimits)
			if err != nil {
				t.Fatal(err)
			}
			for _, m := range []*Metadata{local, object} {
				if m.Viewer != tc.viewer || m.MediaType != tc.media {
					t.Fatalf("分类错误：%+v", m)
				}
			}
		})
	}
}
