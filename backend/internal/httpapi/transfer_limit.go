package httpapi

import (
	"context"
	"io"
	"math"
	"net/http"
	"sync"
	"time"
)

// 请求体和响应体共享一次请求的额度；首次传输可突发一秒的字节数。
type byteBucket struct {
	rate   int64
	mu     sync.Mutex
	tokens float64
	last   time.Time
}

func (b *byteBucket) wait(ctx context.Context, n int) error {
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		b.mu.Lock()
		now := time.Now()
		rate := float64(b.rate)
		b.tokens = min(rate, b.tokens+now.Sub(b.last).Seconds()*rate)
		b.last = now
		if b.tokens >= float64(n) {
			b.tokens -= float64(n)
			b.mu.Unlock()
			return ctx.Err()
		}
		delay := time.Duration(math.Ceil((float64(n) - b.tokens) / rate * float64(time.Second)))
		b.mu.Unlock()

		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
}

type limitedResponseWriter struct {
	http.ResponseWriter
	ctx    context.Context
	bucket *byteBucket
}

func (w *limitedResponseWriter) Write(p []byte) (int, error) {
	if err := w.ctx.Err(); err != nil {
		return 0, err
	}
	if len(p) == 0 {
		return w.ResponseWriter.Write(p)
	}
	written := 0
	for len(p) > 0 {
		chunk := int(min(int64(len(p)), w.bucket.rate))
		if err := w.bucket.wait(w.ctx, chunk); err != nil {
			return written, err
		}
		n, err := w.ResponseWriter.Write(p[:chunk])
		written += n
		if err != nil {
			return written, err
		}
		if n != chunk {
			return written, io.ErrShortWrite
		}
		p = p[n:]
	}
	return written, nil
}

func (w *limitedResponseWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

type limitedRequestBody struct {
	io.ReadCloser
	ctx    context.Context
	bucket *byteBucket
}

func (r *limitedRequestBody) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	n, err := r.ReadCloser.Read(p[:int(min(int64(len(p)), r.bucket.rate))])
	// 只对实际读取的字节收费；EOF 不消耗额度。
	if waitErr := r.bucket.wait(r.ctx, n); waitErr != nil {
		return 0, waitErr
	}
	return n, err
}

func limitTransfer(next http.Handler, rate int64) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		bucket := &byteBucket{rate: rate, tokens: float64(rate), last: time.Now()}
		if r.Body != nil && r.Body != http.NoBody {
			r.Body = &limitedRequestBody{ReadCloser: r.Body, ctx: ctx, bucket: bucket}
		}
		next.ServeHTTP(&limitedResponseWriter{ResponseWriter: w, ctx: ctx, bucket: bucket}, r)
	})
}
