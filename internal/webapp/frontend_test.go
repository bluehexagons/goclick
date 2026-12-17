package webapp

import (
	"bytes"
	"compress/gzip"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"path"
	"regexp"
	"strings"
	"testing"
)

func frontendTestApp(t *testing.T) *App {
	t.Helper()
	frontend, err := loadEmbeddedFrontend()
	if err != nil {
		t.Fatal(err)
	}
	return &App{publicAssets: frontend.public}
}

func TestFrontendCompressedAssetNegotiation(t *testing.T) {
	app := frontendTestApp(t)
	get := func(method, encoding, etag string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		request := httptest.NewRequest(method, "/app.js", nil)
		request.Header.Set("Accept-Encoding", encoding)
		request.Header.Set("If-None-Match", etag)
		app.frontend(response, request)
		if response.Header().Get("Vary") != "Accept-Encoding" {
			t.Fatal("asset response must vary by Accept-Encoding")
		}
		return response
	}
	identity := get(http.MethodGet, "", "")
	compressed := get(http.MethodGet, "br, GZIP", "")
	if identity.Code != http.StatusOK || compressed.Code != http.StatusOK ||
		compressed.Header().Get("Content-Encoding") != "gzip" ||
		compressed.Header().Get("ETag") == identity.Header().Get("ETag") ||
		compressed.Body.Len() >= identity.Body.Len() {
		t.Fatal("gzip must serve a smaller representation with a distinct ETag")
	}
	reader, err := gzip.NewReader(compressed.Body)
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	decoded, err := io.ReadAll(reader)
	if err != nil || !bytes.Equal(decoded, identity.Body.Bytes()) {
		t.Fatalf("gzip does not decode to the embedded asset: %v", err)
	}
	for _, encoding := range []string{"br", "*;q=1, gzip;q=0", "gzip;q=0.5, identity;q=1"} {
		response := get(http.MethodGet, encoding, identity.Header().Get("ETag"))
		if response.Code != http.StatusNotModified || response.Header().Get("Content-Encoding") != "" {
			t.Errorf("expected identity revalidation with Accept-Encoding %q", encoding)
		}
	}
	gzipETag := compressed.Header().Get("ETag")
	revalidated := get(http.MethodGet, "br, *;q=0.5", gzipETag)
	if revalidated.Code != http.StatusNotModified || revalidated.Body.Len() != 0 {
		t.Fatal("the gzip representation must revalidate")
	}
	head := get(http.MethodHead, "gzip", identity.Header().Get("ETag"))
	if head.Code != http.StatusOK || head.Body.Len() != 0 || head.Header().Get("ETag") != gzipETag ||
		head.Header().Get("Content-Encoding") != "gzip" {
		t.Fatal("HEAD should negotiate gzip without a body or a match on the identity ETag")
	}
}

func TestFrontendBrowserCompatibilityAssets(t *testing.T) {
	app := frontendTestApp(t)
	indexResponse := httptest.NewRecorder()
	app.frontend(indexResponse, httptest.NewRequest(http.MethodGet, "/", nil))
	if indexResponse.Code != http.StatusOK {
		t.Fatalf("index status = %d, want %d", indexResponse.Code, http.StatusOK)
	}
	if !strings.Contains(
		indexResponse.Body.String(),
		`pattern="[A-Za-z0-9_\-]+"`,
	) {
		t.Fatal("username pattern does not escape the hyphen for HTML RegExp v mode")
	}

	iconResponse := httptest.NewRecorder()
	app.frontend(
		iconResponse,
		httptest.NewRequest(http.MethodGet, "/favicon.svg", nil),
	)
	if iconResponse.Code != http.StatusOK {
		t.Fatalf("favicon status = %d, want %d", iconResponse.Code, http.StatusOK)
	}
	if contentType := iconResponse.Header().Get("Content-Type"); contentType != "image/svg+xml" {
		t.Fatalf("favicon Content-Type = %q, want %q", contentType, "image/svg+xml")
	}
}

// The Content-Security-Policy allows only same-origin files, so browsers drop
// inline styles, scripts and handlers in served markup. Firefox also applies
// that to SVG sprites referenced by <use>, which silently changes their colors.
func TestFrontendMarkupAvoidsInlineContentBlockedByPolicy(t *testing.T) {
	blocked := map[string]*regexp.Regexp{
		"style attribute":  regexp.MustCompile(`\sstyle\s*=`),
		"style element":    regexp.MustCompile(`(?i)<style[\s>]`),
		"event handler":    regexp.MustCompile(`(?i)\son[a-z]+\s*=`),
		"javascript: link": regexp.MustCompile(`(?i)javascript:`),
	}
	scriptTag := regexp.MustCompile(`(?i)<script\b[^>]*>`)
	scriptSource := regexp.MustCompile(`(?i)\ssrc\s*=`)
	unchecked := map[string]bool{"web/index.html": true, "web/admin.html": true, "web/icons.svg": true, "web/achievement-icons.svg": true}
	err := fs.WalkDir(webFiles, "web", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		if extension := path.Ext(name); extension != ".html" && extension != ".svg" {
			return nil
		}
		content, err := fs.ReadFile(webFiles, name)
		if err != nil {
			return err
		}
		delete(unchecked, name)
		for label, pattern := range blocked {
			if match := pattern.Find(content); match != nil {
				t.Errorf("%s contains a %s blocked by the Content-Security-Policy: %q", name, label, match)
			}
		}
		for _, tag := range scriptTag.FindAll(content, -1) {
			if !scriptSource.Match(tag) {
				t.Errorf("%s contains an inline script blocked by the Content-Security-Policy: %q", name, tag)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for name := range unchecked {
		t.Errorf("did not check %s", name)
	}
}

func TestFrontendCannotExposeAdminPageThroughEncodedPaths(t *testing.T) {
	app, _, _, _ := adminTestApp(t)
	handler := app.Handler()
	for _, test := range []struct {
		target string
		status int
	}{
		{"/admin", http.StatusUnauthorized},
		{"/admin.html", http.StatusUnauthorized},
		{"/%61dmin.html", http.StatusUnauthorized},
		{"/%2fadmin.html", http.StatusNotFound},
		{"/x%2f..%2fadmin.html", http.StatusNotFound},
		{"/%2e/admin.html", http.StatusNotFound},
	} {
		t.Run(test.target, func(t *testing.T) {
			for _, method := range []string{http.MethodGet, http.MethodHead} {
				response := httptest.NewRecorder()
				handler.ServeHTTP(response, httptest.NewRequest(method, test.target, nil))
				if response.Code != test.status {
					t.Fatalf("%s status = %d, want %d", method, response.Code, test.status)
				}
			}
		})
	}
}

func TestFrontendOnlyServesPublicAssets(t *testing.T) {
	app := frontendTestApp(t)
	for _, target := range []string{
		"/", "/index.html", "/app.js", "/app.css",
		"/admin.js", "/admin.css", "/favicon.svg", "/icons.svg", "/achievement-icons.svg", "/language-flags.svg",
		"/button-material.svg", "/button-glow.svg", "/button-thought.svg", "/background-grain.svg",
	} {
		response := httptest.NewRecorder()
		app.frontend(response, httptest.NewRequest(http.MethodGet, target, nil))
		if response.Code != http.StatusOK {
			t.Fatalf("public asset %s returned %d", target, response.Code)
		}
	}
	for _, target := range []string{"/admin.html", "/missing.js"} {
		response := httptest.NewRecorder()
		app.frontend(response, httptest.NewRequest(http.MethodGet, target, nil))
		if response.Code != http.StatusNotFound {
			t.Fatalf("non-public asset %s returned %d", target, response.Code)
		}
	}
}

func TestFrontendRevalidatesUnchangedAssets(t *testing.T) {
	app := frontendTestApp(t)
	for _, name := range []string{"/", "/app.js", "/app.css"} {
		initial := httptest.NewRecorder()
		app.frontend(initial, httptest.NewRequest(http.MethodGet, name, nil))
		etag := initial.Header().Get("ETag")
		if initial.Code != http.StatusOK || etag == "" || initial.Body.Len() == 0 {
			t.Fatalf("first request for %s returned %d with ETag %q", name, initial.Code, etag)
		}
		conditional := httptest.NewRequest(http.MethodGet, name, nil)
		conditional.Header.Set("If-None-Match", etag)
		cached := httptest.NewRecorder()
		app.frontend(cached, conditional)
		if cached.Code != http.StatusNotModified || cached.Body.Len() != 0 || cached.Header().Get("Cache-Control") != "no-cache" {
			t.Fatalf("unchanged %s returned %d with %d bytes and cache control %q", name, cached.Code, cached.Body.Len(), cached.Header().Get("Cache-Control"))
		}
		conditional.Header.Set("If-None-Match", `"old-content"`)
		changed := httptest.NewRecorder()
		app.frontend(changed, conditional)
		if changed.Code != http.StatusOK || changed.Body.String() != initial.Body.String() {
			t.Fatalf("changed %s returned %d with %d bytes", name, changed.Code, changed.Body.Len())
		}
	}
}

func TestPublicAssetsDoNotExhaustAccountOrHealthBudget(t *testing.T) {
	app, _, _, _ := adminTestApp(t)
	handler := app.Handler()
	get := func(method, target string) int {
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest(method, target, nil))
		return response.Code
	}
	for i := 0; i < 600; i++ {
		if status := get(http.MethodHead, "/app.js"); status != http.StatusOK {
			t.Fatalf("asset %d returned %d", i+1, status)
		}
	}
	if status := get(http.MethodGet, "/"); status != http.StatusTooManyRequests {
		t.Fatalf("exhausted asset budget returned %d", status)
	}
	if status := get(http.MethodGet, "/api/game"); status != http.StatusUnauthorized {
		t.Fatalf("account endpoint was throttled by asset traffic: %d", status)
	}
	if status := get(http.MethodGet, "/up"); status != http.StatusOK {
		t.Fatalf("health check was throttled by asset traffic: %d", status)
	}
}
