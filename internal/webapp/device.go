package webapp

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"net/http"
	"time"
)

// A device cookie marks a browser that has signed in to an account. Sign-in
// attempts for that account from the browser use the cookie's own rate-limit
// bucket, so failed attempts elsewhere cannot lock the owner out. The cookie
// grants no access: the password is still checked. Its key exists only in
// memory, so a restart returns every browser to the per-identifier bucket.
const (
	deviceCookie      = "goclick_device"
	devicePayloadSize = 8 + 8 + 16 // user ID, expiry, random nonce
	deviceTokenSize   = devicePayloadSize + sha256.Size
	deviceLimitPrefix = "login-device:"
)

func newDeviceKey() []byte {
	key := make([]byte, 32)
	rand.Read(key) // crypto/rand.Read does not return errors.
	return key
}

func (a *App) deviceMAC(payload []byte) []byte {
	mac := hmac.New(sha256.New, a.deviceKey)
	mac.Write(payload)
	return mac.Sum(nil)
}

func (a *App) setDeviceCookie(w http.ResponseWriter, userID int64, now time.Time) {
	expires := now.Add(a.sessionTTL)
	token := make([]byte, devicePayloadSize, deviceTokenSize)
	binary.BigEndian.PutUint64(token, uint64(userID))
	binary.BigEndian.PutUint64(token[8:], uint64(expires.Unix()))
	rand.Read(token[16:devicePayloadSize])
	token = append(token, a.deviceMAC(token)...)
	http.SetCookie(w, &http.Cookie{
		Name: deviceCookie, Value: base64.RawURLEncoding.EncodeToString(token),
		Path: "/", Expires: expires, MaxAge: max(1, int(expires.Sub(now).Seconds())),
		HttpOnly: true, Secure: a.secureCookies, SameSite: http.SameSiteStrictMode,
	})
}

// knownDeviceLimitKey returns the rate-limit key of a valid, unexpired device
// cookie issued for userID.
func (a *App) knownDeviceLimitKey(r *http.Request, userID int64) (string, bool) {
	cookie, err := r.Cookie(deviceCookie)
	if err != nil || base64.RawURLEncoding.DecodedLen(len(cookie.Value)) != deviceTokenSize {
		return "", false
	}
	token, err := base64.RawURLEncoding.DecodeString(cookie.Value)
	if err != nil || len(token) != deviceTokenSize {
		return "", false
	}
	payload := token[:devicePayloadSize]
	if !hmac.Equal(token[devicePayloadSize:], a.deviceMAC(payload)) {
		return "", false
	}
	expires := time.Unix(int64(binary.BigEndian.Uint64(payload[8:])), 0)
	if int64(binary.BigEndian.Uint64(payload)) != userID || !a.now().Before(expires) {
		return "", false
	}
	return deviceLimitPrefix + base64.RawURLEncoding.EncodeToString(payload[16:]), true
}
