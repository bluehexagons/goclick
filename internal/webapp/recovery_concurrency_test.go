package webapp

import (
	"bytes"
	"context"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"sync"
	"testing"
	"time"
)

type pausedBody struct {
	started chan struct{}
	release chan struct{}
	once    sync.Once
}

func (b *pausedBody) Read([]byte) (int, error) {
	b.once.Do(func() { close(b.started) })
	<-b.release
	return 0, io.EOF
}

func awaitResponse(t *testing.T, result <-chan *httptest.ResponseRecorder) *httptest.ResponseRecorder {
	t.Helper()
	select {
	case response := <-result:
		return response
	case <-time.After(2 * time.Second):
		t.Fatal("request blocked behind an incomplete body")
		return nil
	}
}

func serveAsync(handler http.Handler, request *http.Request) <-chan *httptest.ResponseRecorder {
	result := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		result <- response
	}()
	return result
}

func TestAnonymousRecoveryCannotQueueExclusiveAccess(t *testing.T) {
	app, _, _, _ := adminTestApp(t)
	handler := app.Handler()
	body := &pausedBody{started: make(chan struct{}), release: make(chan struct{})}
	request := httptest.NewRequest("POST", "/api/auth/login", body)
	request.Header.Set("Content-Type", "application/json")
	login := serveAsync(handler, request)
	defer func() { close(body.release); awaitResponse(t, login) }()
	<-body.started
	response := awaitResponse(t, serveAsync(handler, httptest.NewRequest("POST", "/api/admin/backups/restore", nil)))
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("restore status = %d", response.Code)
	}
	response = awaitResponse(t, serveAsync(handler, httptest.NewRequest("GET", "/up", nil)))
	if response.Code != http.StatusOK {
		t.Fatalf("health status = %d", response.Code)
	}
}

func TestRecoveryUploadAllowsRequestsAndRechecksRevokedSession(t *testing.T) {
	app, db, client, id := adminTestApp(t)
	handler := app.Handler()
	var payload bytes.Buffer
	writer := multipart.NewWriter(&payload)
	if err := writer.WriteField("password", "password123"); err != nil {
		t.Fatal(err)
	}
	if err := writer.WriteField("confirmation", "RESTORE"); err != nil {
		t.Fatal(err)
	}
	part, err := writer.CreateFormFile("backup", "snapshot.db")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write([]byte("unused because access is revoked")); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	body := &pausedBody{started: make(chan struct{}), release: make(chan struct{})}
	request := httptest.NewRequest("POST", "http://goclick.test/api/admin/backups/restore", io.MultiReader(&payload, body))
	request.Header.Set("Content-Type", writer.FormDataContentType())
	origin, _ := url.Parse("http://goclick.test")
	for _, cookie := range client.Jar.Cookies(origin) {
		request.AddCookie(cookie)
	}
	result := serveAsync(handler, request)
	released := false
	defer func() {
		if !released {
			close(body.release)
			awaitResponse(t, result)
		}
	}()
	<-body.started
	response := awaitResponse(t, serveAsync(handler, httptest.NewRequest("GET", "/up", nil)))
	if response.Code != http.StatusOK {
		t.Fatalf("upload blocked health: %d", response.Code)
	}
	if err := db.SetPassword(context.Background(), id, "replacement-password", time.Now()); err != nil {
		t.Fatal(err)
	}
	close(body.release)
	released = true
	response = awaitResponse(t, result)
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("revoked upload status = %d: %s", response.Code, response.Body.String())
	}
	if response.Header().Get("X-GoClick-User-ID") != "" || response.Header().Get("X-GoClick-Session-Expires") != "" {
		t.Fatalf("revoked upload retained session headers: %v", response.Header())
	}
	files, err := os.ReadDir(app.backupDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != 0 {
		t.Fatal("revoked upload created a recovery snapshot")
	}
}

type blockingWriter struct {
	header  http.Header
	code    int
	started chan struct{}
	release chan struct{}
	once    sync.Once
}

func (w *blockingWriter) Header() http.Header  { return w.header }
func (w *blockingWriter) WriteHeader(code int) { w.code = code }
func (w *blockingWriter) Write(p []byte) (int, error) {
	w.once.Do(func() { close(w.started) })
	<-w.release
	return len(p), nil
}

func TestAdminExportReleasesRequestGateBeforeStreaming(t *testing.T) {
	app, _, client, _ := adminTestApp(t)
	handler := app.Handler()
	request := httptest.NewRequest("POST", "http://goclick.test/api/admin/backups/export", bytes.NewBufferString(`{"password":"password123"}`))
	request.Header.Set("Content-Type", "application/json")
	origin, _ := url.Parse("http://goclick.test")
	for _, cookie := range client.Jar.Cookies(origin) {
		request.AddCookie(cookie)
	}
	writer := &blockingWriter{header: make(http.Header), started: make(chan struct{}), release: make(chan struct{})}
	done := make(chan struct{})
	go func() {
		defer close(done)
		handler.ServeHTTP(writer, request)
	}()
	defer func() { close(writer.release); <-done }()
	select {
	case <-writer.started:
	case <-time.After(2 * time.Second):
		t.Fatal("export did not start streaming")
	}
	acquired := make(chan struct{})
	go func() {
		app.requestGate.Lock()
		app.requestGate.Unlock()
		close(acquired)
	}()
	select {
	case <-acquired:
	case <-time.After(2 * time.Second):
		t.Fatal("export held requestGate while streaming response")
	}
}

func TestEmptyBackupUploadReturnsBadRequest(t *testing.T) {
	_, _, client, _ := adminTestApp(t)
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	_ = writer.WriteField("password", "password123")
	_ = writer.WriteField("confirmation", "RESTORE")
	_, _ = writer.CreateFormFile("backup", "empty.db")
	_ = writer.Close()
	request, err := http.NewRequest("POST", "http://goclick.test/api/admin/backups/restore", &body)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Content-Type", writer.FormDataContentType())
	response, err := client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusBadRequest {
		t.Fatalf("empty backup status = %d, want 400", response.StatusCode)
	}
}

func TestAuthLimiterOverflowDoesNotBlockHealthOrUsers(t *testing.T) {
	app, _, _, _ := adminTestApp(t)
	for i := 0; len(app.authLimiter.entries) < maxLimiterEntries; i++ {
		if ok, _ := app.authLimiter.allow("login-id:"+strconv.Itoa(i), 1, time.Minute); !ok {
			t.Fatalf("auth limiter rejected before capacity at %d", i)
		}
	}
	if ok, _ := app.authLimiter.allow("login-id:overflow", 1, time.Minute); ok {
		t.Fatal("auth limiter accepted key past capacity")
	}
	if ok, _ := app.healthLimiter.allow("health:198.51.100.1", 1, time.Minute); !ok {
		t.Fatal("auth limiter overflow blocked health bucket")
	}
	if ok, _ := app.userLimiter.allow("click:999", 1, time.Minute); !ok {
		t.Fatal("auth limiter overflow blocked user bucket")
	}
	if ok, _ := app.limiter.allow("request:198.51.100.1", 1, time.Minute); !ok {
		t.Fatal("auth limiter overflow blocked request bucket")
	}
	if ok, _ := app.assetLimiter.allow("asset:198.51.100.1", 1, time.Minute); !ok {
		t.Fatal("auth limiter overflow blocked asset bucket")
	}
}
