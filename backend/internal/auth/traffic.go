package auth

func (s *Service) initTraffic() error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var exists bool
	if err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM pragma_table_info('account') WHERE name='traffic_quota')`).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		if _, err = tx.Exec(`ALTER TABLE account ADD COLUMN traffic_quota INTEGER NOT NULL DEFAULT 0`); err != nil {
			return err
		}
	}
	if _, err = tx.Exec(`CREATE TABLE IF NOT EXISTS traffic_usage (
 account_id INTEGER NOT NULL REFERENCES account(id), week TEXT NOT NULL, category TEXT NOT NULL,
 bytes INTEGER NOT NULL, PRIMARY KEY(account_id, week, category))`); err != nil {
		return err
	}
	return tx.Commit()
}
