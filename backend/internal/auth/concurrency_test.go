package auth

import (
	"errors"
	"testing"
	"time"
)

func TestSessionReadDuringRevocation(t *testing.T) {
	s, err := Open(t.TempDir(), "session-read-password")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	token, _, err := s.Login("admin", "session-read-password", "", "local")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.readers.Exec("DELETE FROM sessions"); err == nil {
		t.Fatal("只读连接允许写入")
	}
	tx, err := s.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err = tx.Exec("DELETE FROM sessions"); err != nil {
		t.Fatal(err)
	}
	result := make(chan error, 1)
	go func() { _, err := s.Authenticate(token); result <- err }()
	select {
	case err = <-result:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("写事务阻塞会话查询")
	}
	if err = tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Authenticate(token); !errors.Is(err, ErrCredentials) {
		t.Fatal("撤销提交后仍有授权", err)
	}
}

// 使用真实 WAL 文件与并发会话查询，排除建库和密码哈希开销。
func BenchmarkSessionRead(b *testing.B) {
	s, err := Open(b.TempDir(), "benchmark-password")
	if err != nil {
		b.Fatal(err)
	}
	defer s.Close()
	token, _, err := s.Login("admin", "benchmark-password", "", "local")
	if err != nil {
		b.Fatal(err)
	}
	db := s.readers
	start := db.Stats()
	b.ResetTimer()
	b.RunParallel(func(pb *testing.PB) {
		for pb.Next() {
			p, err := s.Authenticate(token)
			if err != nil || p.ID != 1 {
				b.Error("会话验证失败", err)
				return
			}
		}
	})
	b.StopTimer()
	b.ReportMetric(float64(db.Stats().WaitDuration-start.WaitDuration)/float64(b.N), "wait-ns/op")
}
