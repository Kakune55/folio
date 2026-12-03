package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"strings"
)

type trafficRequestKey struct{}

type trafficRequest struct {
	meter     *trafficMeter
	accountID int64
	quota     int64
	category  trafficCategory
}

func attributeTraffic(r *http.Request, id int64, category trafficCategory) {
	if meter, ok := r.Context().Value(trafficRequestKey{}).(*trafficRequest); ok {
		meter.accountID, meter.category = id, category
	}
}

type trafficReader struct {
	io.ReadCloser
	*trafficRequest
}

func (r *trafficReader) Read(p []byte) (int, error) {
	n, err := r.ReadCloser.Read(p)
	r.meter.add(r.accountID, r.category, n)
	return n, err
}

type trafficWriter struct {
	http.ResponseWriter
	*trafficRequest
	head bool
}

func (w *trafficWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
func (w *trafficWriter) Write(p []byte) (int, error) {
	n, err := w.ResponseWriter.Write(p)
	if !w.head {
		w.meter.add(w.accountID, w.category, n)
	}
	return n, err
}

// 与速率限制使用同一 HTTP 入口；计数在限速器外侧，只读取实际通过的字节。
func meterTransfer(next http.Handler, meter *trafficMeter) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path
		if (!strings.HasPrefix(path, "/api/v1/") && path != "/mcp") || isApplicationDocumentation(path) {
			next.ServeHTTP(w, r)
			return
		}
		switch path {
		case "/api/v1/auth/login", "/api/v1/auth/logout", "/api/v1/auth/me", "/api/v1/workspace/events", "/api/v1/public/challenge", "/api/v1/healthz", "/api/v1/user/erase", "/api/v1/user/erase/verify":
			next.ServeHTTP(w, r)
			return
		}
		transfer := &trafficRequest{meter: meter}
		r = r.WithContext(context.WithValue(r.Context(), trafficRequestKey{}, transfer))
		if r.Body != nil && r.Body != http.NoBody {
			r.Body = &trafficReader{ReadCloser: r.Body, trafficRequest: transfer}
		}
		next.ServeHTTP(&trafficWriter{ResponseWriter: w, trafficRequest: transfer, head: r.Method == http.MethodHead}, r)
	})
}

// ServeContent 在 Range 错误时会清除缓存头；私有 API 的最终响应仍必须禁止缓存。
type apiResponseWriter struct{ http.ResponseWriter }

func (w *apiResponseWriter) WriteHeader(status int) {
	w.Header().Set("Cache-Control", "no-store")
	w.ResponseWriter.WriteHeader(status)
}
func (w *apiResponseWriter) Write(body []byte) (int, error) {
	w.Header().Set("Cache-Control", "no-store")
	return w.ResponseWriter.Write(body)
}
func (w *apiResponseWriter) ReadFrom(reader io.Reader) (int64, error) {
	w.Header().Set("Cache-Control", "no-store")
	return io.Copy(w.ResponseWriter, reader)
}
func (w *apiResponseWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// 静态资源与 API 共享同源服务；文件操作均需认证，Cookie 写入另需 CSRF。
func New(assets fs.FS, options Options) http.Handler {
	mux := http.NewServeMux()
	api := &api{Options: options}
	api.register(mux)
	mux.HandleFunc("GET /api/v1/healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
	})
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusNotFound)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "not_found", "message": "接口尚未实现"}})
	})
	static := http.FileServerFS(assets)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "请求方法不受支持", http.StatusMethodNotAllowed)
			return
		}
		if r.URL.Path == "/" || r.URL.Path == "/index.html" {
			if _, err := fs.Stat(assets, "index.html"); err != nil {
				http.Error(w, "前端尚未构建，请运行 make build", http.StatusServiceUnavailable)
				return
			}
		}
		if strings.HasPrefix(r.URL.Path, "/assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		switch r.URL.Path {
		case "/sw.js":
			w.Header().Set("Content-Type", "application/javascript")
		case "/manifest.webmanifest":
			w.Header().Set("Content-Type", "application/manifest+json")
		}
		// FileServer 默认重定向 /index.html；预缓存需要可直接用作导航回退的响应。
		if r.URL.Path == "/index.html" || r.URL.Path == "/api-docs" || r.URL.Path == "/user-setting" || r.URL.Path == "/system-setting" || r.URL.Path == "/shares" || strings.HasPrefix(r.URL.Path, "/s/") {
			clone := r.Clone(r.Context())
			url := *r.URL
			url.Path = "/"
			clone.URL = &url
			static.ServeHTTP(w, clone)
			return
		}
		static.ServeHTTP(w, r)
	})
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		public := strings.HasPrefix(r.URL.Path, "/s/") || strings.HasPrefix(r.URL.Path, "/api/v1/public/")
		if public {
			w.Header().Set("X-Robots-Tag", "noindex, nofollow, noarchive")
		}
		w.Header().Set("Referrer-Policy", "no-referrer")
		images := "img-src 'self' data:"
		if !public {
			images += " https: http:"
		}
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "+images+"; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
		if strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/mcp" {
			w.Header().Set("Cache-Control", "no-store")
			w = &apiResponseWriter{w}
		}
		mux.ServeHTTP(w, r)
	})
	if options.RateLimitBytes > 0 {
		return limitTransfer(handler, options.RateLimitBytes)
	}
	return handler
}
