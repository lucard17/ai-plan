package main

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/mattermost/mattermost/server/public/plugin"
)

// deadRPCWriter mimics the plugin RPC response writer after Mattermost closed the stream (the browser canceled the
// request): its Header() returns nil.
type deadRPCWriter struct{}

func (deadRPCWriter) Header() http.Header         { return nil }
func (deadRPCWriter) Write(b []byte) (int, error) { return len(b), nil }
func (deadRPCWriter) WriteHeader(int)             {}

// errBody fails every read the way the RPC request body does when the request is canceled.
type errBody struct{ err error }

func (b errBody) Read([]byte) (int, error) { return 0, b.err }

// canceledRequest: a browser that cancels a proxied request used to kill the plugin process — the body read failed,
// proxy answered http.Error on a response writer whose Header() is nil, and http.Error panicked ("assignment to entry
// in nil map"). The request must now finish quietly.
func TestProxyCanceledRequestDoesNotPanic(t *testing.T) {
	p := &Plugin{}
	p.SetAPI(newBotAPI())
	p.mu.Lock()
	p.cfg = configuration{PlanURL: "http://127.0.0.1:1/", ServiceKey: strings.Repeat("k", 32)}
	p.mu.Unlock()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	r := httptest.NewRequest("POST", "/plan/api/questions/Q-1/answer", io.NopCloser(errBody{context.Canceled}))
	p.ServeHTTP(nil, deadRPCWriter{}, r.WithContext(ctx)) // no panic: the response is lost with the canceled client

	// the bare writer does panic, so the check above is not vacuous
	defer func() {
		if recover() == nil {
			t.Fatal("a nil-header writer did not panic without rpcSafeWriter")
		}
	}()
	r2 := httptest.NewRequest("POST", "/plan/api/x", io.NopCloser(errBody{context.Canceled}))
	p.proxy(deadRPCWriter{}, r2)
}

func TestRPCSafeWriterHeaderIsNeverNil(t *testing.T) {
	if (rpcSafeWriter{deadRPCWriter{}}).Header() == nil {
		t.Fatal("Header() of a dead writer is nil")
	}
	rec := httptest.NewRecorder()
	sw := rpcSafeWriter{rec}
	sw.Header().Set("X-Test", "1")
	if rec.Header().Get("X-Test") != "1" {
		t.Fatal("a live writer's header did not pass through")
	}
	if sw.Unwrap() != rec {
		t.Fatal("Unwrap does not return the writer underneath")
	}
}

// panicHeaderWriter panics as soon as a handler touches its headers.
type panicHeaderWriter struct{}

func (panicHeaderWriter) Header() http.Header       { panic("boom") }
func (panicHeaderWriter) Write([]byte) (int, error) { return 0, nil }
func (panicHeaderWriter) WriteHeader(int)           {}

type errLogger struct {
	plugin.API
	calls []string
}

func (l *errLogger) LogError(msg string, _ ...any) { l.calls = append(l.calls, msg) }

// a panic inside a handler is logged, not left to take the plugin process down.
func TestServeHTTPRecoversAPanic(t *testing.T) {
	api := &errLogger{}
	p := &Plugin{}
	p.SetAPI(api)
	r := httptest.NewRequest("GET", "/token", nil)
	r.Header.Set("Mattermost-User-Id", "alice")
	p.ServeHTTP(nil, panicHeaderWriter{}, r)
	if len(api.calls) != 1 {
		t.Fatal("the panic was not logged:", api.calls)
	}
}
