package httpapi

import (
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestM0Routes(t *testing.T) {
	handler := New(fstest.MapFS{"index.html": {Data: []byte("<!doctype html><html lang=\"zh-CN\">Folio</html>")}}, Options{})
	for _, tc := range []struct {
		path   string
		status int
		body   string
	}{
		{"/api/v1/healthz", 200, `"status":"ok"`},
		{"/api/v1/files/revision?path=secret.md", 401, `"code":"unauthenticated"`},
		{"/api/v1/files/content?path=secret.md", 401, `"code":"unauthenticated"`},
		{"/", 200, "Folio"},
		{"/missing.js", 404, "404"},
	} {
		t.Run(tc.path, func(t *testing.T) {
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, httptest.NewRequest("GET", tc.path, nil))
			if response.Code != tc.status || !strings.Contains(response.Body.String(), tc.body) {
				t.Fatalf("非预期响应：%d %s", response.Code, response.Body.String())
			}
			if response.Header().Get("X-Content-Type-Options") != "nosniff" || !strings.Contains(response.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") {
				t.Fatal("缺少安全响应头")
			}
		})
	}
}

func TestPWAStaticHeaders(t *testing.T) {
	handler := New(fstest.MapFS{
		"index.html":             {Data: []byte("<!doctype html><title>Folio</title>")},
		"sw.js":                  {Data: []byte("/* Folio */")},
		"manifest.webmanifest":   {Data: []byte(`{"name":"Folio"}`)},
		"assets/app-HN2xA712.js": {Data: []byte("/* Folio */")},
	}, Options{})
	for _, tc := range []struct{ path, contentType, cache string }{
		{"/sw.js", "application/javascript", "no-cache"},
		{"/manifest.webmanifest", "application/manifest+json", "no-cache"},
		{"/index.html", "text/html; charset=utf-8", "no-cache"},
		{"/", "text/html; charset=utf-8", "no-cache"},
		{"/user-setting", "text/html; charset=utf-8", "no-cache"},
		{"/assets/app-HN2xA712.js", "", "public, max-age=31536000, immutable"},
	} {
		t.Run(tc.path, func(t *testing.T) {
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, httptest.NewRequest("GET", tc.path, nil))
			if response.Code != 200 || response.Header().Get("Cache-Control") != tc.cache ||
				(tc.contentType != "" && response.Header().Get("Content-Type") != tc.contentType) {
				t.Fatalf("非预期静态响应：%d %v", response.Code, response.Header())
			}
		})
	}
}

func TestImageContentSecurityPolicy(t *testing.T) {
	handler := New(fstest.MapFS{"index.html": {Data: []byte("<!doctype html><title>Folio</title>")}}, Options{})
	for _, tc := range []struct{ path, images string }{
		{"/", "img-src 'self' data: https: http:"},
		{"/s/example", "img-src 'self' data:"},
		{"/api/v1/public/unknown", "img-src 'self' data:"},
	} {
		t.Run(tc.path, func(t *testing.T) {
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, httptest.NewRequest("GET", tc.path, nil))
			want := "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " + tc.images + "; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
			if got := response.Header().Values("Content-Security-Policy"); len(got) != 1 || got[0] != want {
				t.Fatalf("非预期 CSP：%v", got)
			}
			if got := response.Header().Values("Referrer-Policy"); len(got) != 1 || got[0] != "no-referrer" {
				t.Fatalf("非预期 Referrer-Policy：%v", got)
			}
		})
	}
}
