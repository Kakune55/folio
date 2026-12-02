package httpapi

import (
	"context"
	"encoding/json"
	"folio/internal/search"
	"folio/internal/storage"
	"net/http/httptest"
	"strings"
	"testing"
)

type concurrentLinkWorkspace struct {
	storage.Workspace
	change     string
	backupFail string
}

func (s *concurrentLinkWorkspace) SaveLinkBackup(name, body, revision string) (string, error) {
	if name == s.backupFail {
		return "", &storage.Error{Code: "quota_exceeded"}
	}
	id, err := s.Workspace.SaveLinkBackup(name, body, revision)
	if err == nil && name == s.change {
		_, err = s.Workspace.Write(name, "并发正文", revision, false)
	}
	return id, err
}

func TestLinkMoveSkipsConcurrentVersionAndRecovers(t *testing.T) {
	e := newMCPTestEnv(t, "")
	entry, err := e.handler.get(1)
	if err != nil {
		t.Fatal(err)
	}
	s := entry.store
	const original = "[原文](./target.md#标题)\r\n"
	var revision string
	for _, name := range []string{"target.md", "first.md", "second.md", "third.md", "draft.md"} {
		v, err := s.Write(name, original, "", true)
		if err != nil {
			t.Fatal(err)
		}
		if name == "target.md" {
			revision = v
		}
	}
	idx, err := search.Open(t.TempDir(), s, 4096)
	if err != nil {
		t.Fatal(err)
	}
	defer idx.Close()
	if _, err = idx.MoveSources(context.Background(), "target.md", 20); err != nil {
		t.Fatal(err)
	}
	workspace := &concurrentLinkWorkspace{Workspace: s, change: "second.md", backupFail: "third.md"}
	a := &api{Options: Options{Workspace: workspace, Search: idx}}
	preview := httptest.NewRecorder()
	pr := httptest.NewRequest("POST", "/", strings.NewReader(`{"from":"target.md","to":"moved.md"}`))
	pr.Header.Set("Content-Type", "application/json")
	pr.Header.Set("If-Match", `"`+revision+`"`)
	a.previewMoveLinks(preview, pr)
	var plan moveLinkPlan
	if preview.Code != 200 || json.Unmarshal(preview.Body.Bytes(), &plan) != nil || plan.Count != 5 {
		t.Fatal(preview.Code, preview.Body.String())
	}
	move := httptest.NewRecorder()
	req := httptest.NewRequest("PATCH", "/", strings.NewReader(`{"from":"target.md","to":"moved.md","linkPlan":"`+plan.ID+`","skipLinksFor":["draft.md"]}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("If-Match", `"`+revision+`"`)
	// 目标存在时不得修改任何引用，且解除冲突后可沿用同一预览。
	destRev, err := s.Write("moved.md", "占位", "", true)
	if err != nil {
		t.Fatal(err)
	}
	a.executeMove(move, req)
	if move.Code != 409 {
		t.Fatal(move.Code, move.Body.String())
	}
	if f, _ := s.Read("first.md"); f.Content != original {
		t.Fatal(f.Content)
	}
	if _, err = s.Trash("moved.md", destRev); err != nil {
		t.Fatal(err)
	}
	move = httptest.NewRecorder()
	req = httptest.NewRequest("PATCH", "/", strings.NewReader(`{"from":"target.md","to":"moved.md","linkPlan":"`+plan.ID+`","skipLinksFor":["draft.md"]}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("If-Match", `"`+revision+`"`)
	a.executeMove(move, req)
	var response struct{ Links []linkMoveResult }
	if move.Code != 200 || json.Unmarshal(move.Body.Bytes(), &response) != nil || len(response.Links) != 5 {
		t.Fatal(move.Code, move.Body.String())
	}
	assert := func(name, want string) {
		t.Helper()
		f, err := s.Read(name)
		if err != nil || f.Content != want {
			t.Fatalf("%s: %+v %v", name, f, err)
		}
	}
	assert("first.md", "[原文](./moved.md#标题)\r\n")
	history, total, err := s.HistoryList("first.md", 0, 10)
	if err != nil || total != 1 || len(history) != 1 || history[0].Source != storage.HistoryLinks {
		t.Fatal(history, total, err)
	}
	if old, err := s.ReadHistory("first.md", history[0].ID); err != nil || old.Content != original {
		t.Fatal(old, err)
	}
	assert("second.md", "并发正文")
	assert("third.md", original)
	assert("draft.md", original)
	if response.Links[0].Status != "skipped" || response.Links[1].Status != "updated" || response.Links[2].Status != "skipped" || response.Links[4].Status != "failed" {
		t.Fatalf("%+v", response.Links)
	}
	copy, err := s.Restore(response.Links[1].BackupID)
	if err != nil {
		t.Fatal(err)
	}
	assert(copy, original)
	workspace.backupFail = ""
	retry := httptest.NewRecorder()
	retryRequest := httptest.NewRequest("POST", "/", strings.NewReader(`{"linkPlan":"`+plan.ID+`"}`))
	retryRequest.Header.Set("Content-Type", "application/json")
	a.retryMoveLinks(retry, retryRequest)
	if retry.Code != 200 {
		t.Fatal(retry.Code, retry.Body.String())
	}
	assert("third.md", "[原文](./moved.md#标题)\r\n")
	assert("second.md", "并发正文")
}
