package httpapi

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"folio/internal/auth"
)

func TestApplicationContractMatchesAuthorization(t *testing.T) {
	var spec struct {
		OpenAPI string `json:"openapi"`
		Paths   map[string]map[string]struct {
			OperationID string            `json:"operationId"`
			Permissions map[string]string `json:"x-folio-permissions"`
			Capability  bool              `json:"x-folio-capability-auth"`
			BrowserOnly bool              `json:"x-folio-browser-only"`
			Security    []json.RawMessage `json:"security"`
		} `json:"paths"`
	}
	if err := json.Unmarshal(applicationSpecification, &spec); err != nil {
		t.Fatal(err)
	}
	if spec.OpenAPI != "3.1.0" {
		t.Fatal(spec.OpenAPI)
	}
	seen := map[string]bool{}
	publicShares := map[string]string{
		"GET /public/challenge": "getShareChallenge", "GET /public/shares/{id}": "getPublicShareInfo",
		"POST /public/shares/{id}/enter": "enterPublicShare",
	}
	for path, methods := range spec.Paths {
		for method, op := range methods {
			if op.OperationID == "" || seen[op.OperationID] {
				t.Fatal("缺失或重复操作 ID", path, method)
			}
			seen[op.OperationID] = true
			if op.Capability {
				if method != "get" || path != "/public/mcp-download/{ticket}" || op.OperationID != "redeemMCPDownload" || len(op.Permissions) != 0 {
					t.Fatal("未声明的票据认证操作", path, method)
				}
				if authorizeToken(&auth.AccessToken{Permissions: auth.TokenPermissions{Files: "write", Search: "write", Trash: "write"}}, httptest.NewRequest("GET", "/api/v1/public/mcp-download/sample", nil)) {
					t.Fatal("票据端点不能由普通Bearer白名单授权")
				}
				continue
			}
			if isApplicationDocumentation("/api/v1" + path) {
				continue
			}
			key := strings.ToUpper(method) + " " + path
			if op.BrowserOnly {
				r := httptest.NewRequest(strings.ToUpper(method), "/api/v1"+strings.ReplaceAll(path, "{id}", "1"), nil)
				if len(op.Security) == 0 || len(op.Permissions) != 0 || authorizeToken(&auth.AccessToken{Permissions: auth.TokenPermissions{Files: "write", Search: "write", Trash: "write"}}, r) {
					t.Fatal("浏览器私有接口不应改变 Bearer 权限边界", key)
				}
				continue
			}
			if id, public := publicShares[key]; public {
				r := httptest.NewRequest(strings.ToUpper(method), "/api/v1"+strings.ReplaceAll(path, "{id}", "sample"), nil)
				if op.OperationID != id || len(op.Permissions) != 0 || op.Security == nil || len(op.Security) != 0 || authorizeToken(&auth.AccessToken{Permissions: auth.TokenPermissions{Files: "write"}}, r) {
					t.Fatal("公开分享不应改变 Bearer 权限边界", key)
				}
				delete(publicShares, key)
				continue
			}
			permission, ok := applicationRoutes[key]
			if !ok {
				t.Fatal("契约暴露了未授权路由", key)
			}
			required := map[string]string{}
			if permission.Group != "application" {
				level := "read"
				if permission.Write {
					level = "write"
				}
				required[permission.Group] = level
				if permission.Group == "trash" && permission.Write {
					required["files"] = "write"
				}
			}
			if len(required) != len(op.Permissions) {
				t.Fatal("权限契约不符", key)
			}
			for name, value := range required {
				if op.Permissions[name] != value {
					t.Fatal("权限契约不符", key, name)
				}
			}
		}
	}
	if len(publicShares) != 0 {
		t.Fatal("公开分享路由缺少契约", publicShares)
	}
	for key := range applicationRoutes {
		method, path, _ := strings.Cut(key, " ")
		if _, ok := spec.Paths[path][strings.ToLower(method)]; !ok {
			t.Fatal("令牌路由缺少契约", key)
		}
	}
}
func TestApplicationSpecificationIsPublicAndStatic(t *testing.T) {
	handler := New(fstest.MapFS{"index.html": {Data: []byte("Folio")}}, Options{})
	for _, credential := range []string{"", "Bearer invalid"} {
		r := httptest.NewRequest("GET", "/api/v1/openapi.json", nil)
		r.Header.Set("Authorization", credential)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != 200 || w.Body.String() != string(applicationSpecification) || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Set-Cookie") != "" {
			t.Fatal(w.Code, w.Header())
		}
	}
}
func TestHeadUsesGetTokenPermission(t *testing.T) {
	read := &auth.AccessToken{Permissions: auth.TokenPermissions{Files: "read", Search: "none", Trash: "none"}}
	if !authorizeToken(read, httptest.NewRequest("HEAD", "/api/v1/files/download?path=note.txt", nil)) {
		t.Fatal("只读 HEAD 被拒绝")
	}
	if authorizeToken(read, httptest.NewRequest("HEAD", "/api/v1/user/tokens", nil)) {
		t.Fatal("HEAD 绕过管理边界")
	}
	if authorizeToken(read, httptest.NewRequest("HEAD", "/api/v1/search", nil)) {
		t.Fatal("HEAD 绕过搜索权限")
	}
}

func TestAgentGuideIsPublicWithoutOpeningWorkspace(t *testing.T) {
	handler := &Accounts{base: New(fstest.MapFS{}, Options{})}
	server := httptest.NewServer(handler)
	defer server.Close()
	for _, method := range []string{"GET", "HEAD"} {
		for _, credential := range []string{"", "Bearer invalid", "Bearer folio_" + strings.Repeat("a", 64)} {
			req, _ := http.NewRequest(method, server.URL+"/api/v1/agent.md", nil)
			req.Header.Set("Authorization", credential)
			resp, err := server.Client().Do(req)
			if err != nil {
				t.Fatal(err)
			}
			body, err := io.ReadAll(resp.Body)
			resp.Body.Close()
			if err != nil || resp.StatusCode != 200 || resp.Header.Get("Content-Type") != "text/markdown; charset=utf-8" || resp.Header.Get("Cache-Control") != "no-store" || resp.Header.Get("X-Content-Type-Options") != "nosniff" || resp.Header.Get("Set-Cookie") != "" {
				t.Fatal(method, resp.StatusCode, resp.Header, err)
			}
			if method == "GET" && string(body) != string(applicationAgentGuide) {
				t.Fatal("指南与嵌入源不一致")
			}
			if method == "HEAD" && len(body) != 0 {
				t.Fatal("HEAD 返回正文")
			}
		}
	}
}
