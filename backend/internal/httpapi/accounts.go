package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"folio/internal/auth"
	"folio/internal/config"
	"folio/internal/search"
	"folio/internal/sharing"
	"folio/internal/storage"
)

type accountWorkspace struct {
	refs     int
	lastUsed time.Time
	events   *changeHub
	handler  http.Handler
	store    storage.Workspace
	index    *search.Index
	id       string
	gate     sync.RWMutex
	erase    eraseChallenge
}
type Accounts struct {
	closeOnce      sync.Once
	closeErr       error
	pending        map[int64]*workspaceOpen
	workspaceStats workspaceStats
	closing        bool
	requests       sync.WaitGroup
	stopIdle       func()
	eventsStopped  bool
	shares         *sharing.Service
	started        time.Time
	diskMu         sync.Mutex
	mu             sync.Mutex
	cfg            config.Config
	auth           *auth.Service
	assets         fs.FS
	backend        storage.Factory
	entries        map[int64]*accountWorkspace
	base           http.Handler
	downloads      *mcpDownloads
	traffic        *trafficMeter
	trafficStop    func()
	handler        http.Handler
	now            func() time.Time

	shareChallenges *shareChallenges
}

func NewAccounts(assets fs.FS, cfg config.Config, accounts *auth.Service) (*Accounts, error) {
	return newAccounts(assets, cfg, accounts, time.Now)
}

func newAccounts(assets fs.FS, cfg config.Config, accounts *auth.Service, now func() time.Time) (*Accounts, error) {
	var backend storage.Factory
	var err error
	if cfg.StorageBackend == "s3" {
		var remote *storage.S3Backend
		remote, err = storage.NewS3(context.Background(), cfg.S3)
		if err == nil {
			err = remote.Activate(accounts.Database())
		}
		backend = remote
	} else {
		backend, err = storage.NewLocal(cfg.Workspace, cfg.AppData, accounts.Database())
	}
	if err != nil {
		return nil, err
	}
	demoUser, demoSeeded, err := accounts.ConfigureDemo(cfg.DemoMode)
	if err != nil {
		backend.Close()
		return nil, fmt.Errorf("配置 Demo 账号失败，请使用独立演示数据目录或检查现有账号：%w", err)
	}
	raw, err := accounts.SystemSettings()
	if err != nil {
		backend.Close()
		return nil, err
	}
	if len(raw) > 0 {
		var saved systemSettings
		if err = json.Unmarshal(raw, &saved); err == nil {
			err = saved.validate()
		}
		if err != nil {
			backend.Close()
			return nil, err
		}
		cfg.Limits = saved.Limits
		cfg.IndexLimit = saved.IndexLimit
	}
	a := &Accounts{started: time.Now(), now: now, cfg: cfg, auth: accounts, assets: assets, backend: backend, entries: map[int64]*accountWorkspace{}, traffic: newTrafficMeter(accounts.Database(), now, cfg.TrafficReset)}
	a.shares, err = sharing.OpenLeased(accounts.Database(), func(id int64) (storage.Workspace, bool, func(), error) {
		user, e := a.auth.User(id)
		if e != nil {
			return nil, false, nil, e
		}
		entry, release, e := a.acquire(id)
		if e != nil {
			return nil, false, nil, e
		}
		return entry.store, user.Enabled, release, nil
	})
	if err != nil {
		backend.Close()
		return nil, err
	}
	if err = a.shares.Start(); err != nil {
		a.Close()
		return nil, err
	}
	if cfg.ShareChallenge {
		a.shareChallenges = newShareChallenges()
	}
	a.downloads = newMCPDownloads(a.auth, func(id int64) (storage.Workspace, string, error) {
		entry, err := a.get(id)
		if err != nil {
			return nil, "", err
		}
		return entry.store, entry.id, nil
	})
	a.downloads.traffic = a.traffic
	a.downloads.guard = a.guardAccount
	a.base = New(assets, a.options())
	if cfg.DemoMode && !demoSeeded {
		if err := a.seedDemoWorkspace(demoUser); err != nil {
			a.Close()
			return nil, err
		}
	}
	stop, done := make(chan struct{}), make(chan struct{})
	a.trafficStop = sync.OnceFunc(func() { close(stop); <-done })
	go a.traffic.run(stop, done)
	a.handler = meterTransfer(http.HandlerFunc(a.dispatch), a.traffic)
	a.startIdle()
	return a, nil
}
func (a *Accounts) options() Options {
	return Options{MCPDownloads: a.downloads, Shares: a.shares, shareChallenges: a.shareChallenges, System: a, Auth: a.auth, SecureCookie: a.cfg.SecureCookie, Origin: a.cfg.Origin, RateLimitBytes: a.cfg.RateLimitBytes, WorkspaceFor: func(id int64) (string, error) {
		entry, err := a.get(id)
		if err != nil {
			return "", err
		}
		return entry.id, nil
	}, UserUsage: func(id int64) (storage.Usage, error) {
		entry, release, err := a.acquire(id)
		if err != nil {
			return storage.Usage{}, err
		}
		defer release()
		return entry.store.Usage()
	}}
}
func (a *Accounts) openWorkspace(id int64, limits storage.Limits, indexLimit int64) (*accountWorkspace, error) {
	if _, err := a.auth.User(id); err != nil {
		return nil, err
	}
	store, err := a.backend.OpenUser(id)
	if err != nil {
		return nil, err
	}
	if err = store.SetLimits(limits); err != nil {
		return nil, errors.Join(err, a.backend.CloseUser(id))
	}
	store.SetQuota(func() (int64, error) { u, e := a.auth.User(id); return u.Quota, e })
	index, err := search.OpenUser(a.cfg.AppData, id, store, indexLimit)
	if err != nil {
		return nil, errors.Join(err, a.backend.CloseUser(id))
	}
	store.SetIndexUsage(index.Usage)
	identity, err := store.Identity()
	if err != nil {
		return nil, errors.Join(err, index.Close(), a.backend.CloseUser(id))
	}
	options := a.options()
	options.Workspace = store
	options.Search = index
	options.Events = newChangeHub()
	options.OwnerID = id
	options.WorkspaceID = a.auth.WorkspaceID(fmt.Sprintf("user:%d:%s", id, identity))
	entry := &accountWorkspace{events: options.Events, handler: New(a.assets, options), store: store, index: index, id: options.WorkspaceID}
	return entry, nil
}
func (a *Accounts) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	a.mu.Lock()
	if a.closing {
		a.mu.Unlock()
		http.Error(w, "服务正在关闭", http.StatusServiceUnavailable)
		return
	}
	a.requests.Add(1)
	a.mu.Unlock()
	defer a.requests.Done()
	if a.handler == nil {
		a.dispatch(w, r)
		return
	}
	a.handler.ServeHTTP(w, r)
}
func (a *Accounts) dispatch(w http.ResponseWriter, r *http.Request) {
	// 接口契约只有静态公开定义，不打开账号工作区。
	if isApplicationDocumentation(r.URL.Path) {
		a.base.ServeHTTP(w, r)
		return
	}
	// 登录与静态文件使用公共路由；所有业务资源按服务端身份分派。
	if r.URL.Path == "/mcp" || (!strings.HasPrefix(r.URL.Path, "/api/v1/public/") && strings.HasPrefix(r.URL.Path, "/api/v1/") && r.URL.Path != "/api/v1/auth/login" && r.URL.Path != "/api/v1/healthz") {
		p, access, err := authenticateRequest(a.auth, r)
		if err == nil && (r.URL.Path != "/mcp" || access != nil) {
			category := trafficNotes
			if access != nil {
				category = trafficAPI
			}
			attributeTraffic(r, p.ID, category)
		}
		if access != nil && r.URL.Path != "/mcp" && !authorizeToken(access, r) {
			w.Header().Set("Cache-Control", "no-store")
			writeError(w, 403, "token_forbidden", "访问令牌没有此接口的权限", nil)
			return
		}
		if err == nil && (r.URL.Path != "/mcp" || access != nil) {
			entry, release, err := a.acquire(p.ID)
			if err != nil {
				log.Printf("用户工作区打开失败：%v", err)
				w.Header().Set("Cache-Control", "no-store")
				writeError(w, 503, "workspace_unavailable", "工作区打开失败，请重试或联系管理员", nil)
				return
			}
			defer release()
			// SSE 不修改数据且会长期保持连接；真正的抹除在鉴权后取得独占锁。
			if !((r.Method == http.MethodPost && r.URL.Path == "/api/v1/user/erase") || r.URL.Path == "/api/v1/workspace/events") {
				if !entry.gate.TryRLock() {
					attributeTraffic(r, 0, trafficNotes)
					eraseConflict(w)
					return
				}
				defer entry.gate.RUnlock()
			}
			entry.handler.ServeHTTP(w, r)
			return
		}
	}
	a.base.ServeHTTP(w, r)
}
func (a *Accounts) Close() error {
	a.closeOnce.Do(func() { a.closeErr = a.closeResources() })
	return a.closeErr
}
func (a *Accounts) closeResources() error {
	a.mu.Lock()
	a.closing = true
	a.mu.Unlock()
	a.StopEvents()
	if a.stopIdle != nil {
		a.stopIdle()
	}
	a.requests.Wait()
	if a.shareChallenges != nil {
		a.shareChallenges.stop()
	}
	shareErr := a.shares.Close()
	if a.trafficStop != nil {
		a.trafficStop()
		shareErr = errors.Join(shareErr, a.traffic.flush())
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.eventsStopped = true
	var err error
	for id, e := range a.entries {
		if e.events != nil {
			e.events.close()
		}
		err = errors.Join(err, e.index.Close(), a.backend.CloseUser(id))
	}
	return errors.Join(err, shareErr, a.backend.Close())
}
