package webapp

import (
	"encoding/base64"
	"io"
	"log/slog"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"

	"github.com/bluehexagons/goclick/internal/store"
)

func TestKnownDeviceSignsInWhileOthersAreRateLimited(t *testing.T) {
	database, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { database.Close() })
	clock := time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)
	app, err := New(database, Config{
		Logger:       slog.New(slog.NewTextHandler(io.Discard, nil)),
		Now:          func() time.Time { return clock },
		SessionTTL:   time.Hour,
		passwordCost: bcrypt.MinCost,
	})
	if err != nil {
		t.Fatal(err)
	}
	handler := app.Handler()
	browser := func(address string) *http.Client {
		jar, err := cookiejar.New(nil)
		if err != nil {
			t.Fatal(err)
		}
		return &http.Client{Jar: jar, Transport: handlerTransport{handler: handler, remoteAddr: address}}
	}
	const base = "http://goclick.test"
	login := func(client *http.Client, username, password string) int {
		t.Helper()
		response := jsonRequest(t, client, http.MethodPost, base+"/api/auth/login", map[string]string{"username": username, "password": password}, nil)
		response.Body.Close()
		return response.StatusCode
	}
	signup := func(client *http.Client, username string) {
		t.Helper()
		response := jsonRequest(t, client, http.MethodPost, base+"/api/auth/signup", map[string]string{"username": username, "password": "password123"}, nil)
		response.Body.Close()
		if response.StatusCode != http.StatusCreated {
			t.Fatalf("signup %s status = %d", username, response.StatusCode)
		}
	}
	// Each lockout uses a fresh attacker address so only identifier limits apply.
	attackers := 0
	lockOut := func(username string) {
		t.Helper()
		attackers++
		attacker := browser("198.51.100." + string(rune('0'+attackers)) + ":1000")
		for attempt := 1; attempt <= 4; attempt++ {
			status := login(attacker, username, "wrong-password")
			if want := map[bool]int{true: http.StatusUnauthorized, false: http.StatusTooManyRequests}[attempt <= 3]; status != want {
				t.Fatalf("attack on %s attempt %d status = %d, want %d", username, attempt, status, want)
			}
		}
	}

	owner := browser("203.0.113.10:1000")
	signup(owner, "device_owner")
	signup(browser("203.0.113.11:1000"), "other_player")
	lockOut("device_owner")
	if status := login(owner, "device_owner", "password123"); status != http.StatusOK {
		t.Fatalf("known device login status = %d, want 200 despite the identifier limit", status)
	}
	if status := login(browser("203.0.113.12:1000"), "device_owner", "password123"); status != http.StatusTooManyRequests {
		t.Fatalf("new browser login status = %d, want the identifier limit", status)
	}
	lockOut("other_player")
	if status := login(owner, "other_player", "password123"); status != http.StatusTooManyRequests {
		t.Fatalf("device cookie for another account bypassed the limit: status %d", status)
	}

	// A known device still has its own small budget. Move past the per-IP
	// window so only the device limit applies.
	clock = clock.Add(21 * time.Second)
	for attempt := 1; attempt <= 4; attempt++ {
		status := login(owner, "device_owner", "wrong-password")
		if want := map[bool]int{true: http.StatusUnauthorized, false: http.StatusTooManyRequests}[attempt <= 3]; status != want {
			t.Fatalf("known device wrong attempt %d status = %d, want %d", attempt, status, want)
		}
	}

	// Altered or expired cookies fall back to the identifier limit.
	clock = clock.Add(2 * time.Minute)
	ownerURL, _ := url.Parse(base)
	var issued *http.Cookie
	for _, cookie := range owner.Jar.Cookies(ownerURL) {
		if cookie.Name == deviceCookie {
			issued = cookie
		}
	}
	if issued == nil {
		t.Fatal("sign-in did not issue a device cookie")
	}
	tampered := browser("203.0.113.13:1000")
	altered, err := base64.RawURLEncoding.DecodeString(issued.Value)
	if err != nil {
		t.Fatal(err)
	}
	altered[len(altered)-1] ^= 1
	tampered.Jar.SetCookies(ownerURL, []*http.Cookie{{Name: deviceCookie, Value: base64.RawURLEncoding.EncodeToString(altered)}})
	lockOut("device_owner")
	if status := login(tampered, "device_owner", "password123"); status != http.StatusTooManyRequests {
		t.Fatalf("altered device cookie login status = %d, want the identifier limit", status)
	}
	if status := login(owner, "device_owner", "password123"); status != http.StatusOK {
		t.Fatalf("known device login status = %d after its budget reset, want 200", status)
	}
	clock = clock.Add(time.Hour + time.Second)
	lockOut("device_owner")
	stale := browser("203.0.113.14:1000")
	stale.Jar.SetCookies(ownerURL, []*http.Cookie{issued})
	if status := login(stale, "device_owner", "password123"); status != http.StatusTooManyRequests {
		t.Fatalf("expired device cookie login status = %d, want the identifier limit", status)
	}
}

func TestSessionRenewalRefreshesDeviceCookie(t *testing.T) {
	base, client := testServer(t)
	response := jsonRequest(t, client, http.MethodPost, base+"/api/auth/signup", map[string]string{"username": "renewing_player", "password": "password123"}, nil)
	var signedUp struct {
		User struct {
			ID string `json:"id"`
		} `json:"user"`
	}
	decodeResponse(t, response, &signedUp)
	response = jsonRequest(t, client, http.MethodPost, base+"/api/auth/renew", nil, map[string]string{"X-GoClick-User-ID": signedUp.User.ID})
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("renew status = %d", response.StatusCode)
	}
	for _, cookie := range response.Cookies() {
		if cookie.Name == deviceCookie && cookie.HttpOnly && cookie.SameSite == http.SameSiteStrictMode && cookie.MaxAge > 0 {
			return
		}
	}
	t.Fatal("renewal did not refresh the device cookie")
}

func TestDeviceCookieSurvivesRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "test.db")
	start := func(path string) (*store.Store, *App) {
		t.Helper()
		database, err := store.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		app, err := New(database, Config{
			Logger:       slog.New(slog.NewTextHandler(io.Discard, nil)),
			passwordCost: bcrypt.MinCost,
		})
		if err != nil {
			database.Close()
			t.Fatal(err)
		}
		return database, app
	}
	database, app := start(path)
	client := &http.Client{Transport: handlerTransport{handler: app.Handler()}}
	response := jsonRequest(t, client, http.MethodPost, "http://goclick.test/api/auth/signup", map[string]string{"username": "restart_owner", "password": "password123"}, nil)
	var issued *http.Cookie
	for _, cookie := range response.Cookies() {
		if cookie.Name == deviceCookie {
			issued = cookie
		}
	}
	var signedUp struct {
		User struct {
			ID string `json:"id"`
		} `json:"user"`
	}
	decodeResponse(t, response, &signedUp)
	if issued == nil {
		t.Fatal("signup did not issue a device cookie")
	}
	userID, err := strconv.ParseInt(signedUp.User.ID, 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Close(); err != nil {
		t.Fatal(err)
	}

	request := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
	request.AddCookie(issued)
	database, restarted := start(path)
	defer database.Close()
	if _, ok := restarted.knownDeviceLimitKey(request, userID); !ok {
		t.Fatal("a restart invalidated the device cookie")
	}
	other, unrelated := start(filepath.Join(t.TempDir(), "other.db"))
	defer other.Close()
	if _, ok := unrelated.knownDeviceLimitKey(request, userID); ok {
		t.Fatal("another database's server accepted the device cookie")
	}
}
