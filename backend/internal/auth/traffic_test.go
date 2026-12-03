package auth

import "testing"

func TestTrafficMigrationPreservesExistingAccount(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, "traffic-migration-password")
	if err != nil {
		t.Fatal(err)
	}
	// 模拟已有多账号库尚无流量字段和用量表。
	_, err = s.Database().Exec(`DROP TABLE traffic_usage; ALTER TABLE account DROP COLUMN traffic_quota`)
	if closeErr := s.Close(); err != nil || closeErr != nil {
		t.Fatal(err, closeErr)
	}
	s, err = Open(dir, "")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	admin, err := s.User(1)
	if err != nil || !admin.Admin || admin.Quota != DefaultQuota || admin.TrafficQuota != 0 {
		t.Fatal(admin, err)
	}
	if _, err := s.Database().Exec(`INSERT INTO traffic_usage VALUES(1,'2026-11-30T00:00','notes',15)`); err != nil {
		t.Fatal(err)
	}
}
