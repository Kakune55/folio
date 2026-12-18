package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"folio/internal/fileio"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/argon2"
	_ "modernc.org/sqlite"
)

const SessionLifetime = 7 * 24 * time.Hour

type Principal struct {
	ID           int64  `json:"id"`
	Admin        bool   `json:"admin"`
	Username     string `json:"username"`
	CSRF         string `json:"csrfToken"`
	TrafficQuota int64  `json:"-"`
}
type attempt struct {
	count int
	until time.Time
}
type Service struct {
	db         *sql.DB
	readers    *sql.DB
	lock       *os.File
	root       *os.Root
	salt, hash []byte
	mu         sync.Mutex
	attempts   map[string]attempt
	loginMu    sync.Mutex
	demoUserID atomic.Int64
}

var ErrCredentials = errors.New("账号或密码错误")
var ErrRateLimited = errors.New("尝试次数过多，请稍后重试")
var ErrLoginBusy = errors.New("正在验证其他登录请求，请稍后重试")

func Open(dir, initialPassword string) (*Service, error) {
	return open(dir, initialPassword, false)
}

func open(dir, initialPassword string, existingOnly bool) (*Service, error) {
	root, err := privateDirectory(dir)
	if err != nil {
		return nil, err
	}
	keepRoot := false
	defer func() {
		if !keepRoot {
			root.Close()
		}
	}()
	// 重置不能因路径写错而初始化一套新账号。
	if existingOnly {
		file, err := privateFile(root, "app.db", false)
		if err != nil {
			return nil, err
		}
		file.Close()
	}
	lock, err := privateFile(root, "instance.lock", true)
	if err != nil {
		return nil, err
	}
	if err = fileio.Lock(lock); err != nil {
		lock.Close()
		return nil, errors.New("此应用数据目录已有运行中的实例")
	}
	f, err := privateFile(root, "app.db", !existingOnly)
	if err != nil {
		lock.Close()
		return nil, err
	}
	if err = f.Chmod(0o600); err != nil {
		f.Close()
		lock.Close()
		return nil, err
	}
	f.Close()
	for _, name := range []string{"app.db-wal", "app.db-shm", "app.db-journal"} {
		file, err := privateFile(root, name, false)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			lock.Close()
			return nil, err
		}
		file.Close()
	}
	// SQLite 在受信任的应用数据目录中按普通路径打开，访问权限由运行用户/ACL 管理。
	uri := fileio.FileURL(filepath.Join(root.Name(), "app.db")) + "?_pragma=busy_timeout(5000)&_pragma=trusted_schema(OFF)&_pragma=journal_mode(WAL)&_pragma=synchronous(FULL)"
	db, err := sql.Open("sqlite", uri)
	if err != nil {
		lock.Close()
		return nil, err
	}
	db.SetMaxOpenConns(1)
	service := &Service{db: db, lock: lock, root: root, attempts: make(map[string]attempt)}
	keepRoot = true
	closeOnError := func(err error) (*Service, error) { service.Close(); return nil, err }
	if !existingOnly {
		if _, err = db.Exec(`CREATE TABLE IF NOT EXISTS account (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL COLLATE NOCASE UNIQUE DEFAULT 'admin', enabled INTEGER NOT NULL DEFAULT 1, admin INTEGER NOT NULL DEFAULT 0, quota INTEGER NOT NULL DEFAULT 5368709120 CHECK(quota>=0), salt BLOB NOT NULL, hash BLOB NOT NULL);
 CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, expires INTEGER NOT NULL, user_id INTEGER NOT NULL DEFAULT 1);`); err != nil {
			return closeOnError(err)
		}
	}
	if _, err = db.Exec("SELECT username,enabled,admin,quota FROM account LIMIT 0"); err != nil {
		return closeOnError(errors.New("账号库为旧版或结构损坏；开发版本不提供迁移，请停服后清理 workspace 与 app-data 再初始化"))
	}
	if _, err = db.Exec("SELECT user_id FROM sessions LIMIT 0"); err != nil {
		return closeOnError(errors.New("会话结构不受支持，请停服后清理开发数据重新初始化"))
	}
	if err = service.initTraffic(); err != nil {
		return closeOnError(err)
	}
	if err = service.initTokens(); err != nil {
		return closeOnError(err)
	}
	err = db.QueryRow("SELECT salt,hash FROM account WHERE id=1").Scan(&service.salt, &service.hash)
	if errors.Is(err, sql.ErrNoRows) {
		if existingOnly {
			return closeOnError(errors.New("账号不存在，拒绝重置或初始化"))
		}
		if initialPassword == "" {
			// 首次启动生成私密密码文件，不在日志、前端或版本库中泄露密码。
			initialPassword, err = randomToken()
			if err != nil {
				return closeOnError(err)
			}
			passFile, err := createPrivateFile(root, "initial-password")
			if err != nil {
				return closeOnError(fmt.Errorf("初始化密码文件失败，请检查已有文件或指定 FOLIO_PASSWORD_FILE：%w", err))
			}
			_, writeErr := passFile.WriteString(initialPassword + "\n")
			syncErr := passFile.Sync()
			closeErr := passFile.Close()
			if writeErr != nil {
				return closeOnError(writeErr)
			}
			if syncErr != nil {
				return closeOnError(syncErr)
			}
			if closeErr != nil {
				return closeOnError(closeErr)
			}
			if err = fileio.SyncRoot(root); err != nil {
				return closeOnError(err)
			}
		}
		if len(initialPassword) < MinPasswordBytes || len(initialPassword) > 1024 {
			return closeOnError(errors.New("初始密码须为 8 到 1024 字节"))
		}
		service.salt = make([]byte, 16)
		if _, err = rand.Read(service.salt); err != nil {
			return closeOnError(err)
		}
		service.hash = argon2.IDKey([]byte(initialPassword), service.salt, 3, 64*1024, 1, 32)
		if _, err = db.Exec("INSERT INTO account(id,salt,hash,admin) VALUES(1,?,?,1)", service.salt, service.hash); err != nil {
			return closeOnError(err)
		}
	} else if err != nil {
		return closeOnError(err)
	}
	if len(service.salt) != 16 || len(service.hash) != 32 {
		return closeOnError(errors.New("账号数据损坏，拒绝启动"))
	}
	// 独立短查询每次读取 WAL 最新已提交状态。事务和所有写入仍走单连接。
	service.readers, err = sql.Open("sqlite", fileio.FileURL(filepath.Join(root.Name(), "app.db"))+"?mode=ro&_pragma=query_only(ON)&_pragma=trusted_schema(OFF)&_pragma=busy_timeout(5000)")
	if err != nil {
		return closeOnError(err)
	}
	service.readers.SetMaxOpenConns(4)
	service.readers.SetMaxIdleConns(4)
	if err = service.readers.Ping(); err != nil {
		return closeOnError(err)
	}
	return service, nil
}

// WorkspaceID 混入账号初始化盐，既不暴露根路径，也不复用另一套应用数据的恢复记录。
func (s *Service) WorkspaceID(identity string) string {
	sum := sha256.Sum256([]byte("folio-workspace-v1:" + hex.EncodeToString(s.salt) + ":" + identity))
	return hex.EncodeToString(sum[:])
}
func (s *Service) Close() error {
	var err error
	if s.readers != nil {
		err = s.readers.Close()
	}
	if s.db != nil {
		err = errors.Join(err, s.db.Close())
	}
	return errors.Join(err, s.lock.Close(), s.root.Close())
}
func randomToken() (string, error) {
	var bytes [32]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(bytes[:]), nil
}
func tokenHash(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}
func (s *Service) Login(username, password, oldToken, remote string) (string, *Principal, error) {
	// 不让突发请求排队等待高成本哈希；只允许一个在途校验，其他请求立即重试。
	if !s.loginMu.TryLock() {
		return "", nil, ErrLoginBusy
	}
	defer s.loginMu.Unlock()
	if err := s.recordAttempt(remote); err != nil {
		return "", nil, err
	}
	now := time.Now()
	var user Principal
	var salt, hash []byte
	var enabled bool
	err := s.db.QueryRow("SELECT id,username,admin,enabled,salt,hash FROM account WHERE username=?", username).Scan(&user.ID, &user.Username, &user.Admin, &enabled, &salt, &hash)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", nil, err
	}
	if err != nil {
		salt, hash = s.salt, s.hash
	}
	candidate := argon2.IDKey([]byte(password), salt, 3, 64*1024, 1, 32)
	if subtle.ConstantTimeCompare(candidate, hash) != 1 || err != nil || !enabled {
		return "", nil, ErrCredentials
	}
	token, err := randomToken()
	if err != nil {
		return "", nil, err
	}
	csrf, err := randomToken()
	if err != nil {
		return "", nil, err
	}
	tx, err := s.db.Begin()
	if err != nil {
		return "", nil, err
	}
	defer tx.Rollback()
	if _, err = tx.Exec("DELETE FROM sessions WHERE token_hash=? OR expires<=?", tokenHash(oldToken), now.Unix()); err != nil {
		return "", nil, err
	}
	if _, err = tx.Exec("INSERT INTO sessions(token_hash,csrf,expires,user_id) SELECT ?,?,?,id FROM account WHERE id=? AND enabled=1 AND hash=?", tokenHash(token), csrf, now.Add(SessionLifetime).Unix(), user.ID, hash); err != nil {
		return "", nil, err
	}
	if err = tx.Commit(); err != nil {
		return "", nil, err
	}
	s.clearAttempts(remote)
	user.CSRF = csrf
	return token, &user, nil
}

func (s *Service) recordAttempt(key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	for key, value := range s.attempts {
		if now.After(value.until) {
			delete(s.attempts, key)
		}
	}
	value := s.attempts[key]
	if value.count >= 5 {
		return ErrRateLimited
	}
	// 单用户服务采用全局尝试上限，防止伪造大量来源耗尽 Argon2 内存。
	if len(s.attempts) >= 1000 {
		return ErrRateLimited
	}
	value.count++
	value.until = now.Add(10 * time.Minute)
	s.attempts[key] = value
	return nil
}

func (s *Service) clearAttempts(key string) {
	s.mu.Lock()
	delete(s.attempts, key)
	s.mu.Unlock()
}
func (s *Service) Authenticate(token string) (*Principal, error) {
	if len(token) != 64 {
		return nil, ErrCredentials
	}
	var user Principal
	if err := s.readers.QueryRow("SELECT a.id,a.username,a.admin,s.csrf,a.traffic_quota FROM sessions s JOIN account a ON a.id=s.user_id WHERE s.token_hash=? AND s.expires>? AND a.enabled=1", tokenHash(token), time.Now().Unix()).Scan(&user.ID, &user.Username, &user.Admin, &user.CSRF, &user.TrafficQuota); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrCredentials
		}
		return nil, err
	}
	return &user, nil
}
func (s *Service) Logout(token string) error {
	_, err := s.db.Exec("DELETE FROM sessions WHERE token_hash=?", tokenHash(token))
	return err
}

// Database 返回受实例锁保护的核心连接池；借用方不得关闭。
func (s *Service) Database() *sql.DB        { return s.db }
func (s *Service) ReaderStats() sql.DBStats { return s.readers.Stats() }

// OpenExisting 供停服维护使用，路径错误时不创建账号库。
func OpenExisting(dir string) (*Service, error) { return open(dir, "", true) }
