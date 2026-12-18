package httpapi

import (
	"errors"
	"log"
	"time"
)

type workspaceOpen struct {
	done chan struct{}
	err  error
}

// 由 Accounts.mu 保护，只记录聚合值，不保留用户或文件标识。
type workspaceStats struct {
	Opens       uint64  `json:"opens"`
	OpenErrors  uint64  `json:"openErrors"`
	OpenSeconds float64 `json:"openSeconds"`
	Waits       uint64  `json:"waits"`
	WaitSeconds float64 `json:"waitSeconds"`
	Evictions   uint64  `json:"evictions"`
}

// get 用于读取不可变身份，或调用方已通过请求持有该账号的引用。
func (a *Accounts) get(id int64) (*accountWorkspace, error) {
	e, release, err := a.acquire(id)
	if err == nil {
		release()
	}
	return e, err
}

func (a *Accounts) acquire(id int64) (*accountWorkspace, func(), error) {
	a.mu.Lock()
	for a.entries[id] == nil {
		if p := a.pending[id]; p != nil {
			start := time.Now()
			a.mu.Unlock()
			<-p.done
			a.mu.Lock()
			a.workspaceStats.Waits++
			a.workspaceStats.WaitSeconds += time.Since(start).Seconds()
			if p.err != nil {
				a.mu.Unlock()
				return nil, nil, p.err
			}
			continue
		}
		if a.pending == nil {
			a.pending = make(map[int64]*workspaceOpen)
		}
		p := &workspaceOpen{done: make(chan struct{})}
		a.pending[id] = p
		limits, indexLimit := a.cfg.Limits, a.cfg.IndexLimit
		a.mu.Unlock()
		start := time.Now()
		e, err := a.openWorkspace(id, limits, indexLimit)
		a.mu.Lock()
		a.workspaceStats.OpenSeconds += time.Since(start).Seconds()
		delete(a.pending, id)
		p.err = err
		close(p.done)
		if err != nil {
			a.workspaceStats.OpenErrors++
			a.mu.Unlock()
			return nil, nil, err
		}
		// 初始化期间管理员可能已更新限制；发布前同步到最新配置。
		if limits != a.cfg.Limits {
			_ = e.store.SetLimits(a.cfg.Limits)
		}
		if indexLimit != a.cfg.IndexLimit {
			e.index.SetBodyLimit(a.cfg.IndexLimit)
		}
		if a.eventsStopped {
			e.events.close()
		}
		a.entries[id] = e
		a.workspaceStats.Opens++
	}
	e := a.entries[id]
	e.refs++
	a.mu.Unlock()
	return e, func() {
		a.mu.Lock()
		e.refs--
		e.lastUsed = time.Now()
		a.mu.Unlock()
	}, nil
}

func (a *Accounts) startIdle() {
	stop, done := make(chan struct{}), make(chan struct{})
	a.stopIdle = func() { close(stop); <-done }
	go func() {
		defer close(done)
		tick := time.NewTicker(5 * time.Minute)
		defer tick.Stop()
		for {
			select {
			case <-stop:
				return
			case now := <-tick.C:
				a.evictIdle(now.Add(-30 * time.Minute))
			}
		}
	}()
}

func (a *Accounts) evictIdle(before time.Time) {
	a.mu.Lock()
	var ids []int64
	for id, e := range a.entries {
		if e.refs == 0 && e.lastUsed.Before(before) {
			ids = append(ids, id)
		}
	}
	a.mu.Unlock()
	for _, id := range ids {
		a.mu.Lock()
		e := a.entries[id]
		if e == nil || e.refs != 0 || !e.lastUsed.Before(before) || e.index.Status().Indexing {
			a.mu.Unlock()
			continue
		}
		// 关闭旧索引、文件句柄期间只让同账号的重新打开等待。
		p := &workspaceOpen{done: make(chan struct{})}
		a.pending[id] = p
		delete(a.entries, id)
		a.workspaceStats.Evictions++
		a.mu.Unlock()
		e.events.close()
		if err := errors.Join(e.index.Close(), a.backend.CloseUser(id)); err != nil {
			log.Printf("回收账号 %d 的工作区失败：%v", id, err)
		}
		a.mu.Lock()
		delete(a.pending, id)
		close(p.done)
		a.mu.Unlock()
	}
}
