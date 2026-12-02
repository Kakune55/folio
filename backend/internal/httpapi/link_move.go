package httpapi

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"folio/internal/links"
	"folio/internal/storage"
	"maps"
	"net/http"
	"strings"
	"sync"
	"time"
)

const moveLinkFiles = 200
const moveLinkEdits = 2000

type moveLinkFile struct {
	Source   string       `json:"source"`
	Path     string       `json:"path"`
	Changes  []links.Edit `json:"changes"`
	revision string
	result   linkMoveResult
	expected string
}
type moveLinkPlan struct {
	ID                 string         `json:"id"`
	Files              []moveLinkFile `json:"files"`
	Count              int            `json:"count"`
	from, to, revision string
	expires            time.Time
	mu                 sync.Mutex
	moved              bool
}
type moveLinkPlans struct {
	mu    sync.Mutex
	plans map[string]*moveLinkPlan
}
type linkMoveResult struct {
	Path     string `json:"path"`
	Status   string `json:"status"`
	Reason   string `json:"reason,omitempty"`
	BackupID string `json:"backupId,omitempty"`
	Revision string `json:"revision,omitempty"`
}
type moveRequest struct {
	From     string   `json:"from"`
	To       string   `json:"to"`
	LinkPlan string   `json:"linkPlan,omitempty"`
	Skip     []string `json:"skipLinksFor,omitempty"`
}

func (p *moveLinkPlans) add(plan *moveLinkPlan) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.plans == nil {
		p.plans = make(map[string]*moveLinkPlan)
	}
	maps.DeleteFunc(p.plans, func(_ string, plan *moveLinkPlan) bool { return time.Now().After(plan.expires) })
	if len(p.plans) >= 32 {
		// 不让多次取消预览阻塞后续操作；已在执行的计划仍持有自己的引用。
		var oldest *moveLinkPlan
		for _, candidate := range p.plans {
			if oldest == nil || candidate.expires.Before(oldest.expires) {
				oldest = candidate
			}
		}
		delete(p.plans, oldest.ID)
	}
	var key [24]byte
	if _, err := rand.Read(key[:]); err != nil {
		return false
	}
	plan.ID, plan.expires = hex.EncodeToString(key[:]), time.Now().Add(30*time.Minute)
	p.plans[plan.ID] = plan
	return true
}
func (p *moveLinkPlans) lock(w http.ResponseWriter, id string) *moveLinkPlan {
	p.mu.Lock()
	plan := p.plans[id]
	p.mu.Unlock()
	if plan == nil || time.Now().After(plan.expires) {
		writeError(w, 409, "link_plan_expired", "链接预览已失效，请重新预览", nil)
		return nil
	}
	if !plan.mu.TryLock() {
		writeError(w, 409, "operation_in_progress", "链接更新正在处理，请稍后核对结果", nil)
		return nil
	}
	return plan
}

func (a *api) previewMoveLinks(w http.ResponseWriter, r *http.Request) {
	revision, ok := precondition(w, r)
	if !ok {
		return
	}
	var body struct {
		From string `json:"from"`
		To   string `json:"to"`
	}
	if !decodeJSON(w, r, 16384, &body) {
		return
	}
	if !validMovePaths(w, body.From, body.To) {
		return
	}
	entry, err := a.Workspace.EntryRevision(body.From)
	if err != nil {
		storageError(w, err)
		return
	}
	if entry.Revision != revision {
		storageError(w, &storage.Error{Code: "revision_conflict", Revision: entry.Revision})
		return
	}
	if a.Search == nil {
		writeError(w, 503, "index_unavailable", "链接索引暂时不可用", nil)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	sources, err := a.Search.MoveSources(ctx, body.From, moveLinkFiles+1)
	if err != nil {
		writeError(w, 503, "index_unavailable", "链接索引未就绪，请重试或仅移动", nil)
		return
	}
	if len(sources) > moveLinkFiles {
		writeError(w, 413, "too_large", "候选文件过多，无法安全预览；可仅移动", nil)
		return
	}
	plan := &moveLinkPlan{from: body.From, to: body.To, revision: revision, Files: []moveLinkFile{}}
	size := 0
	for _, source := range sources {
		if ctx.Err() != nil {
			writeError(w, 503, "index_unavailable", "链接预览超时，请重试或仅移动", nil)
			return
		}
		content, err := a.Workspace.Read(source)
		if err != nil {
			storageError(w, err)
			return
		}
		edits := links.Changes(source, content.Content, body.From, body.To)
		if len(edits) == 0 {
			continue
		}
		plan.Count += len(edits)
		for _, edit := range edits {
			size += len(edit.Old) + len(edit.New)
		}
		if plan.Count > moveLinkEdits || size > 1<<20 {
			writeError(w, 413, "too_large", "链接预览超过上限，可仅移动", nil)
			return
		}
		plan.Files = append(plan.Files, moveLinkFile{Source: source, Path: links.Remap(source, body.From, body.To), Changes: edits, revision: content.Revision})
	}
	if len(plan.Files) > 0 && !a.linkPlans.add(plan) {
		writeError(w, 503, "unavailable", "无法准备链接预览", nil)
		return
	}
	writeJSON(w, 200, plan)
}

func validMovePaths(w http.ResponseWriter, from, to string) bool {
	for _, name := range []string{from, to} {
		if err := storage.ValidPath(name, false); err != nil {
			storageError(w, err)
			return false
		}
	}
	if to == from || strings.HasPrefix(to, from+"/") {
		writeError(w, 400, "invalid_request", "不能移动到原路径或移入自身", nil)
		return false
	}
	return true
}

func linkSkips(w http.ResponseWriter, paths []string) (map[string]bool, bool) {
	if len(paths) > moveLinkFiles {
		writeError(w, 400, "invalid_request", "跳过项超过上限", nil)
		return nil, false
	}
	result := make(map[string]bool, len(paths))
	for _, p := range paths {
		if err := storage.ValidPath(p, false); err != nil {
			storageError(w, err)
			return nil, false
		}
		result[p] = true
	}
	return result, true
}

func (a *api) executeMove(w http.ResponseWriter, r *http.Request) {
	revision, ok := precondition(w, r)
	if !ok {
		return
	}
	var body moveRequest
	if !decodeJSON(w, r, 2<<20, &body) {
		return
	}
	if !validMovePaths(w, body.From, body.To) {
		return
	}
	var plan *moveLinkPlan
	var skip map[string]bool
	if body.LinkPlan != "" {
		plan = a.linkPlans.lock(w, body.LinkPlan)
		if plan == nil {
			return
		}
		defer plan.mu.Unlock()
		if plan.moved || body.From != plan.from || body.To != plan.to || revision != plan.revision {
			writeError(w, 409, "link_plan_mismatch", "移动路径或版本与预览不一致，请重新预览", nil)
			return
		}
		skip, ok = linkSkips(w, body.Skip)
		if !ok {
			return
		}
	} else if len(body.Skip) > 0 {
		writeError(w, 400, "invalid_request", "跳过文件前必须提供链接预览", nil)
		return
	}
	err := a.Workspace.Move(body.From, body.To, revision)
	a.indexChange(r, err, body.From, body.To)
	if err != nil {
		storageError(w, err)
		return
	}
	result := map[string]any{"from": body.From, "to": body.To, "revision": revision}
	if plan != nil {
		plan.moved = true
		result["links"] = a.applyLinkPlan(r, plan, skip, false)
	}
	writeJSON(w, 200, result)
}

func (a *api) retryMoveLinks(w http.ResponseWriter, r *http.Request) {
	var body struct {
		LinkPlan string   `json:"linkPlan"`
		Skip     []string `json:"skipLinksFor,omitempty"`
	}
	if !decodeJSON(w, r, 2<<20, &body) {
		return
	}
	plan := a.linkPlans.lock(w, body.LinkPlan)
	if plan == nil {
		return
	}
	defer plan.mu.Unlock()
	if !plan.moved {
		writeError(w, 409, "link_plan_mismatch", "移动尚未确认，不会改写链接", nil)
		return
	}
	skip, ok := linkSkips(w, body.Skip)
	if !ok {
		return
	}
	writeJSON(w, 200, a.applyLinkPlan(r, plan, skip, true))
}

func (a *api) applyLinkPlan(r *http.Request, plan *moveLinkPlan, skip map[string]bool, retry bool) []linkMoveResult {
	result := make([]linkMoveResult, 0, len(plan.Files))
	for i := range plan.Files {
		file := &plan.Files[i]
		if !retry || file.result.Status == "failed" {
			if skip[file.Source] {
				file.result.Path, file.result.Status, file.result.Reason = file.Path, "skipped", "编辑器有未保存修改或文件正在使用"
			} else {
				a.applyLinkFile(r, file)
			}
		}
		result = append(result, file.result)
	}
	return result
}

func (a *api) applyLinkFile(r *http.Request, file *moveLinkFile) {
	res := &file.result
	res.Path, res.Status, res.Reason = file.Path, "failed", ""
	fail := func(err error) {
		_, code, message, _ := storageFailure(err)
		res.Reason = message
		if code == "revision_conflict" || code == "file_changed" {
			res.Status = "skipped"
		}
	}
	if r.Context().Err() != nil {
		res.Reason = "请求已中断，可重试此项"
		return
	}
	current, err := a.Workspace.Read(file.Path)
	if err != nil {
		fail(err)
		return
	}
	if file.expected != "" && current.Revision == file.expected && res.BackupID != "" {
		// 上次可能已提交但响应未确认；读取精确结果后不重复写入。
		res.Status, res.Revision = "updated", current.Revision
		return
	}
	if current.Revision != file.revision {
		fail(&storage.Error{Code: "revision_conflict"})
		return
	}
	updated, err := links.Apply(current.Content, file.Changes)
	if err != nil {
		res.Status, res.Reason = "skipped", err.Error()
		return
	}
	if updated == current.Content {
		res.Status, res.Reason = "skipped", "没有可安全改写的链接"
		return
	}
	if res.BackupID == "" {
		res.BackupID, err = a.Workspace.SaveLinkBackup(file.Path, current.Content, current.Revision)
		if err != nil {
			fail(err)
			return
		}
	}
	file.expected = fmt.Sprintf("sha256:%x", sha256.Sum256([]byte(updated)))
	rev, err := a.Workspace.Write(file.Path, updated, current.Revision, false, storage.HistoryLinks)
	a.indexChange(r, err, file.Path)
	if err != nil {
		fail(err)
		return
	}
	res.Status, res.Revision = "updated", rev
	for _, change := range file.Changes {
		if change.Reason != "" {
			res.Reason = "部分链接不支持自动改写，见预览"
			break
		}
	}
}
