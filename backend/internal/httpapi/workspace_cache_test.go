package httpapi

import (
	"sync"
	"testing"
	"time"

	"folio/internal/auth"
	"folio/internal/storage"
)

type slowFactory struct {
	storage.Factory
	entered, proceed chan struct{}
	once             sync.Once
}

func (f *slowFactory) OpenUser(id int64) (storage.Workspace, error) {
	if id == 1 {
		f.once.Do(func() { close(f.entered); <-f.proceed })
	}
	return f.Factory.OpenUser(id)
}

func TestWorkspaceIsolationAndIdleRelease(t *testing.T) {
	env := newMCPTestEnv(t, "")
	a := env.handler
	u, err := env.accounts.SaveUser(0, auth.UserInput{Username: "other", Password: "other-password-2026", Enabled: true, Quota: auth.DefaultQuota})
	if err != nil {
		t.Fatal(err)
	}
	slow := &slowFactory{Factory: a.backend, entered: make(chan struct{}), proceed: make(chan struct{})}
	a.backend = slow
	unblock := sync.OnceFunc(func() { close(slow.proceed) })
	defer unblock()
	open := func(id int64) <-chan *accountWorkspace {
		ch := make(chan *accountWorkspace, 1)
		go func() {
			e, err := a.get(id)
			if err != nil {
				t.Error(err)
			}
			ch <- e
		}()
		return ch
	}
	first := open(1)
	<-slow.entered
	same := open(1)
	select {
	case other := <-open(u.ID):
		if other == nil {
			t.Fatal("另一个工作区打开失败")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("慢账号阻塞其他账号")
	}
	unblock()
	entry := <-first
	if entry == nil || entry != <-same {
		t.Fatal("同账号重复创建工作区")
	}
	if _, err = entry.store.Write("keep.md", "保存后回收", "", true); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for entry.index.Status().Indexing && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	_, release, err := a.acquire(1)
	if err != nil {
		t.Fatal(err)
	}
	a.evictIdle(time.Now().Add(time.Hour))
	if got, _ := a.get(1); got != entry {
		t.Fatal("回收了使用中的工作区")
	}
	release()
	a.evictIdle(time.Now().Add(time.Hour))
	reopened, err := a.get(1)
	if err != nil || reopened == entry || reopened.store == entry.store || reopened.id != entry.id {
		t.Fatal("回收后未正确重开", err)
	}
	if got, err := reopened.store.Read("keep.md"); err != nil || got.Content != "保存后回收" {
		t.Fatal(got, err)
	}
}
