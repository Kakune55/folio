package httpapi

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"testing/fstest"
	"time"

	"folio/internal/auth"
	"folio/internal/config"
	"folio/internal/sharing"
	"folio/internal/storage"
)

func TestShareChallengeHTTP(t *testing.T) {
	workspace, data := filepath.Join(t.TempDir(), "workspace"), t.TempDir()
	if err := os.Mkdir(workspace, 0700); err != nil {
		t.Fatal(err)
	}
	accounts, err := auth.Open(data, "share-test-password-123")
	if err != nil {
		t.Fatal(err)
	}
	defer accounts.Close()
	h, err := NewAccounts(fstest.MapFS{}, config.Config{Workspace: workspace, AppData: data, Limits: storage.DefaultLimits, IndexLimit: 1 << 20, ShareChallenge: true}, accounts)
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close()
	_, owner, err := accounts.Login("admin", "share-test-password-123", "", "owner")
	if err != nil {
		t.Fatal(err)
	}
	entry, err := h.get(owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := entry.store.Write("note.txt", "正文", "", true); err != nil {
		t.Fatal(err)
	}
	scan, err := sharing.ScanFiles(entry.store, "note.txt", false)
	if err != nil {
		t.Fatal(err)
	}
	password := "000123"
	record, err := h.shares.Save(owner.ID, "", sharing.Input{Root: "note.txt", Title: "测试分享", Mode: "live", Files: scan.Files, Password: &password})
	if err != nil {
		t.Fatal(err)
	}
	url := "/api/v1/public/shares/" + record.ID
	call := func(method, path string, body []byte, cookie *http.Cookie) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, bytes.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	if w := call("GET", url, nil, nil); w.Code != 200 || !bytes.Contains(w.Body.Bytes(), []byte(`"challenge":true`)) {
		t.Fatal(w.Code, w.Body.String())
	}
	fetchSolution := func() shareChallengeSolution {
		w := call("GET", "/api/v1/public/challenge", nil, nil)
		var issued struct {
			shareChallenge
			MaxNumber int `json:"maxnumber"`
		}
		if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" || json.Unmarshal(w.Body.Bytes(), &issued) != nil || issued.Algorithm != "SHA-256" || issued.MaxNumber != 500000 {
			t.Fatal(w.Code, w.Header(), w.Body.String())
		}
		for number := 0; number <= issued.MaxNumber; number++ {
			hash := sha256.Sum256([]byte(issued.Salt + strconv.Itoa(number)))
			if hex.EncodeToString(hash[:]) == issued.Challenge {
				return shareChallengeSolution{issued.shareChallenge, &number}
			}
		}
		t.Fatal("没有找到符合 ALTCHA 协议的解")
		return shareChallengeSolution{}
	}
	encode := func(s shareChallengeSolution) string {
		raw, err := json.Marshal(s)
		if err != nil {
			t.Fatal(err)
		}
		return base64.StdEncoding.EncodeToString(raw)
	}
	enter := func(code, payload string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]string{"password": code, "altcha": payload})
		return call("POST", url+"/enter", body, nil)
	}
	checkRejected := func(w *httptest.ResponseRecorder) {
		t.Helper()
		if w.Code != 403 || !bytes.Contains(w.Body.Bytes(), []byte(`"code":"challenge_failed"`)) || !bytes.Contains(w.Body.Bytes(), []byte("人机验证失败，请重试")) {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	valid := fetchSolution()
	incorrect := valid
	incorrect.Signature = hex.EncodeToString(make([]byte, sha256.Size))
	checkRejected(enter(password, encode(incorrect)))
	incorrect = valid
	wrongNumber := (*valid.Number + 1) % (shareChallengeMaxNumber + 1)
	incorrect.Number = &wrongNumber
	checkRejected(enter(password, encode(incorrect)))
	incorrect = valid
	incorrect.Algorithm = "SHA-1"
	checkRejected(enter(password, encode(incorrect)))
	incorrect = valid
	incorrect.Salt = "0123456789abcdef0123456789abcdef?expires=" + fmt.Sprintf("%019d", time.Now().Add(-time.Minute).Unix())
	expiredNumber := 12
	incorrect.Number = &expiredNumber
	incorrect.Challenge = shareChallengeHash(incorrect.Salt, expiredNumber)
	incorrect.Signature = hex.EncodeToString(h.shareChallenges.sign(incorrect.Challenge))
	checkRejected(enter(password, encode(incorrect)))
	// 把答案首位移到 expires 中，保持哈希和签名不变，但不允许延长有效期。
	shiftedNumber := 2
	incorrect.Salt += "1"
	incorrect.Number = &shiftedNumber
	checkRejected(enter(password, encode(incorrect)))
	checkRejected(enter(password, ""))
	if w := enter("999999", encode(valid)); w.Code != 403 || !bytes.Contains(w.Body.Bytes(), []byte("分享密码不正确")) {
		t.Fatal(w.Code, w.Body.String())
	}
	checkRejected(enter(password, encode(valid)))
	payload := encode(fetchSolution())
	w := enter(password, payload)
	if w.Code != 200 || len(w.Result().Cookies()) != 1 {
		t.Fatal(w.Code, w.Body.String())
	}
	checkRejected(enter(password, payload))
	if w := call("GET", url+"/manifest", nil, w.Result().Cookies()[0]); w.Code != 200 {
		t.Fatal("后续读取只应要求访客 Cookie", w.Code, w.Body.String())
	}
}

func TestShareChallengePrune(t *testing.T) {
	c := &shareChallenges{used: map[string]int64{"已过期": 10, "未过期": 11}}
	c.prune(10)
	if len(c.used) != 1 || c.used["未过期"] != 11 {
		t.Fatal(c.used)
	}
}
