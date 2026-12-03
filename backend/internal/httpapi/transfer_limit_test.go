package httpapi

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestLimitTransfer(t *testing.T) {
	for _, tc := range []struct {
		name          string
		input, output int
	}{{"读取", 2000, 0}, {"写出", 0, 2000}, {"读写共享", 1000, 1000}} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			body, response := strings.Repeat("a", tc.input), strings.Repeat("b", tc.output)
			handler := limitTransfer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if got, err := io.ReadAll(r.Body); err != nil || string(got) != body {
					t.Fatalf("读取 %d 字节：%v", len(got), err)
				}
				if n, err := io.WriteString(w, response); err != nil || n != len(response) {
					t.Fatalf("写出 %d 字节：%v", n, err)
				}
			}), 1000)
			w, r := httptest.NewRecorder(), httptest.NewRequest("POST", "/", strings.NewReader(body))
			start := time.Now()
			handler.ServeHTTP(w, r)
			if elapsed := time.Since(start); elapsed < 950*time.Millisecond || w.Body.String() != response {
				t.Fatalf("限速耗时 %s，响应 %d 字节", elapsed, w.Body.Len())
			}
		})
	}
}

func TestLimitTransferCancellation(t *testing.T) {
	for _, reading := range []bool{true, false} {
		ctx, cancel := context.WithCancel(context.Background())
		waiting, done := make(chan struct{}), make(chan error, 1)
		r := httptest.NewRequest("POST", "/", strings.NewReader("ab")).WithContext(ctx)
		handler := limitTransfer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			transfer := func() (int, error) {
				if reading {
					return r.Body.Read(make([]byte, 1))
				}
				return w.Write([]byte("a"))
			}
			if _, err := transfer(); err != nil {
				done <- err
				close(waiting)
				return
			}
			close(waiting)
			_, err := transfer()
			done <- err
		}), 1)
		go handler.ServeHTTP(httptest.NewRecorder(), r)
		<-waiting
		// 留出时间让第二次传输进入一秒的令牌等待。
		time.Sleep(10 * time.Millisecond)
		cancel()
		select {
		case err := <-done:
			if !errors.Is(err, context.Canceled) {
				t.Fatalf("读取=%v：应返回 context.Canceled，得到 %v", reading, err)
			}
		case <-time.After(500 * time.Millisecond):
			t.Fatalf("读取=%v：取消未中断限速等待", reading)
		}
	}
}

type transferRecorder struct {
	*httptest.ResponseRecorder
	readFrom bool
}

func (w *transferRecorder) ReadFrom(r io.Reader) (int64, error) {
	w.readFrom = true
	return io.Copy(w.ResponseRecorder, r)
}

func TestRouterTransferLimitDisabled(t *testing.T) {
	handler := New(fstest.MapFS{"index.html": {Data: []byte("folio")}}, Options{})
	w := &transferRecorder{ResponseRecorder: httptest.NewRecorder()}
	handler.ServeHTTP(w, httptest.NewRequest("GET", "/", nil))
	if !w.readFrom || w.Body.String() != "folio" {
		t.Fatal("未配置限速时，静态响应仍应直接使用底层 ResponseWriter")
	}
}

func TestLimitTransferFlush(t *testing.T) {
	recorder := httptest.NewRecorder()
	handler := limitTransfer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if err := http.NewResponseController(&apiResponseWriter{w}).Flush(); err != nil {
			t.Fatal(err)
		}
	}), 1000)
	handler.ServeHTTP(recorder, httptest.NewRequest("GET", "/", nil))
	if !recorder.Flushed {
		t.Fatal("ResponseController 未刷新底层响应")
	}
}
