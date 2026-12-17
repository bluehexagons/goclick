package webapp

import (
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/bluehexagons/goclick/internal/store"
	"golang.org/x/crypto/bcrypt"
)

const maxBackupBytes = 128 << 20
const maxRestoreBody = maxBackupBytes + (64 << 10)

func (a *App) requireAdmin(next http.HandlerFunc) http.HandlerFunc {
	return a.requireUser(func(w http.ResponseWriter, r *http.Request) {
		if !userFromContext(r.Context()).Admin {
			clearSessionHeaders(w)
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "Administrator access required"})
			return
		}
		next(w, r)
	})
}

func (a *App) adminPage(w http.ResponseWriter, r *http.Request) {
	content, err := a.static.Open("admin.html")
	if err != nil {
		a.internalError(w, r, "open admin panel", err)
		return
	}
	defer content.Close()
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = io.Copy(w, content)
}

func pagination(w http.ResponseWriter, r *http.Request) (int, int, bool) {
	page, limit := 1, 25
	var err error
	if value := r.URL.Query().Get("page"); value != "" {
		page, err = strconv.Atoi(value)
		if err != nil {
			page = 0
		}
	}
	if value := r.URL.Query().Get("limit"); value != "" {
		limit, err = strconv.Atoi(value)
		if err != nil {
			limit = 0
		}
	}
	if page < 1 || page > 1_000_000 || limit < 1 || limit > 100 {
		writeJSON(w, 400, map[string]string{"error": "Invalid page or limit"})
		return 0, 0, false
	}
	return limit, (page - 1) * limit, true
}

func playerID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		writeJSON(w, 400, map[string]string{"error": "Invalid player ID"})
		return 0, false
	}
	return id, true
}

func (a *App) adminOverview(w http.ResponseWriter, r *http.Request) {
	out, err := a.store.AdminOverview(r.Context(), a.now())
	if err != nil {
		a.internalError(w, r, "read admin overview", err)
		return
	}
	writeJSON(w, 200, out)
}
func (a *App) adminPlayers(w http.ResponseWriter, r *http.Request) {
	limit, offset, ok := pagination(w, r)
	if !ok {
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	sort := r.URL.Query().Get("sort")
	if sort == "" {
		sort = "recent"
	}
	if len(q) > 128 || (sort != "recent" && sort != "clicks" && sort != "username") {
		writeJSON(w, 400, map[string]string{"error": "Invalid player search or sort"})
		return
	}
	items, total, err := a.store.ListPlayers(r.Context(), q, sort, limit, offset)
	if err != nil {
		a.internalError(w, r, "list admin players", err)
		return
	}
	writeJSON(w, 200, map[string]any{"items": items, "total": total})
}
func (a *App) adminPlayer(w http.ResponseWriter, r *http.Request) {
	id, ok := playerID(w, r)
	if !ok {
		return
	}
	detail, err := a.store.AdminPlayerDetail(r.Context(), id, a.now())
	if errors.Is(err, store.ErrNotFound) {
		writeJSON(w, 404, map[string]string{"error": "Player not found"})
		return
	}
	if err != nil {
		a.internalError(w, r, "read admin player", err)
		return
	}
	writeJSON(w, 200, struct {
		store.AdminPlayer
		Counters       entitiesResponse `json:"counters"`
		ActiveSessions int64            `json:"active_sessions"`
	}{detail.AdminPlayer, entityResponse(detail.Counters), detail.ActiveSessions})
}
func (a *App) adminEntities(w http.ResponseWriter, r *http.Request) {
	id, ok := playerID(w, r)
	if !ok {
		return
	}
	limit, offset, ok := pagination(w, r)
	if !ok {
		return
	}
	if _, err := a.store.AdminPlayer(r.Context(), id); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSON(w, 404, map[string]string{"error": "Player not found"})
		} else {
			a.internalError(w, r, "read archive player", err)
		}
		return
	}
	items, total, err := a.store.ArchivedEntities(r.Context(), id, limit, offset)
	if err != nil {
		a.internalError(w, r, "read admin archive", err)
		return
	}
	writeJSON(w, 200, map[string]any{"items": items, "total": total})
}
func (a *App) adminActivity(w http.ResponseWriter, r *http.Request) {
	limit, offset, ok := pagination(w, r)
	if !ok {
		return
	}
	var id int64
	if value := r.URL.Query().Get("user_id"); value != "" {
		var err error
		id, err = strconv.ParseInt(value, 10, 64)
		if err != nil || id < 1 {
			writeJSON(w, 400, map[string]string{"error": "Invalid player ID"})
			return
		}
	}
	view := store.ActivityView(r.URL.Query().Get("view"))
	switch view {
	case "", store.ActivityRaw, store.ActivityAccounts, store.ActivitySummary, store.ActivityAchievements:
	default:
		writeJSON(w, 400, map[string]string{"error": "Invalid activity view"})
		return
	}
	items, total, err := a.store.Activity(r.Context(), store.ActivityFilter{UserID: id, View: view, Now: a.now()}, limit, offset)
	if err != nil {
		a.internalError(w, r, "read admin activity", err)
		return
	}
	writeJSON(w, 200, map[string]any{"items": items, "total": total})
}
func (a *App) adminAudit(w http.ResponseWriter, r *http.Request) {
	limit, offset, ok := pagination(w, r)
	if !ok {
		return
	}
	items, total, err := a.store.Audit(r.Context(), limit, offset)
	if err != nil {
		a.internalError(w, r, "read admin audit", err)
		return
	}
	writeJSON(w, 200, map[string]any{"items": items, "total": total})
}

func (a *App) allowAdminPassword(w http.ResponseWriter, r *http.Request) bool {
	if ok, retry := a.userLimiter.allow("admin-password:"+strconv.FormatInt(userFromContext(r.Context()).ID, 10), 3, time.Minute); !ok {
		rateLimited(w, retry)
		return false
	}
	return true
}
func (a *App) checkAdminPassword(w http.ResponseWriter, r *http.Request, password, action string) bool {
	if !a.acquirePasswordSlot(w, r) {
		return false
	}
	defer a.releasePasswordSlot()
	user := userFromContext(r.Context())
	if len(password) == 0 || len(password) > 1024 || bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(password)) != nil {
		auditCtx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Second)
		defer cancel()
		if err := a.store.RecordAdminAudit(auditCtx, user, action, "denied", "Password verification failed", a.now()); err != nil {
			a.logger.Error("record admin denial", "error", err)
		}
		writeJSON(w, 403, map[string]string{"error": "Current password is incorrect"})
		return false
	}
	return true
}

func extendTransferDeadlines(w http.ResponseWriter) {
	controller := http.NewResponseController(w)
	deadline := time.Now().Add(2 * time.Minute)
	_ = controller.SetReadDeadline(deadline)
	_ = controller.SetWriteDeadline(deadline)
}

func adminDeadline(w http.ResponseWriter, r *http.Request) (*http.Request, context.CancelFunc) {
	extendTransferDeadlines(w)
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	return r.WithContext(ctx), cancel
}

func (a *App) adminExport(w http.ResponseWriter, r *http.Request) {
	var (
		directory string
		file      *os.File
		size      int64
	)
	func() {
		a.requestGate.RLock()
		defer a.requestGate.RUnlock()
		a.requireAdmin(func(w http.ResponseWriter, r *http.Request) {
			if !a.allowAdminPassword(w, r) {
				return
			}
			var payload struct {
				Password string `json:"password"`
			}
			if !decodeJSON(w, r, &payload) || !a.checkAdminPassword(w, r, payload.Password, "backup_export") {
				return
			}
			r, cancel := adminDeadline(w, r)
			defer cancel()
			stagedDir, err := os.MkdirTemp("", "goclick-export-")
			if err != nil {
				a.internalError(w, r, "stage backup export", err)
				return
			}
			name, err := a.store.Backup(r.Context(), stagedDir, "goclick")
			if err != nil {
				os.RemoveAll(stagedDir)
				a.internalError(w, r, "export backup", err)
				return
			}
			stagedFile, err := os.Open(name)
			if err != nil {
				os.RemoveAll(stagedDir)
				a.internalError(w, r, "open backup export", err)
				return
			}
			info, err := stagedFile.Stat()
			if err != nil {
				stagedFile.Close()
				os.RemoveAll(stagedDir)
				a.internalError(w, r, "inspect backup export", err)
				return
			}
			if err := a.store.RecordAdminAudit(r.Context(), userFromContext(r.Context()), "backup_export", "success", "SQLite snapshot created", a.now()); err != nil {
				stagedFile.Close()
				os.RemoveAll(stagedDir)
				a.internalError(w, r, "audit backup export", err)
				return
			}
			directory, file, size = stagedDir, stagedFile, info.Size()
		})(w, r)
	}()
	if file == nil {
		return
	}
	defer os.RemoveAll(directory)
	defer file.Close()
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Disposition", `attachment; filename="goclick-`+a.now().UTC().Format("20060102T150405Z")+`.db"`)
	w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	w.WriteHeader(200)
	_, _ = io.Copy(w, file)
}

func (a *App) adminRestore(w http.ResponseWriter, r *http.Request) {
	if !a.allowAdminPassword(w, r) {
		return
	}
	// Extend transport deadlines for upload staging before starting the 90s
	// database validation and restore budget.
	extendTransferDeadlines(w)
	reader, err := r.MultipartReader()
	if err != nil {
		writeJSON(w, 415, map[string]string{"error": "Database recovery requires a multipart file upload"})
		return
	}
	directory, err := os.MkdirTemp("", "goclick-upload-")
	if err != nil {
		a.internalError(w, r, "stage database upload", err)
		return
	}
	defer os.RemoveAll(directory)
	file, err := os.CreateTemp(directory, "upload-*.db")
	if err != nil {
		a.internalError(w, r, "create database upload", err)
		return
	}
	defer file.Close()
	seen := make(map[string]bool)
	password, confirmation := "", ""
	for {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			a.uploadError(w, err)
			return
		}
		name := part.FormName()
		if seen[name] || (name != "backup" && name != "password" && name != "confirmation") {
			part.Close()
			writeJSON(w, 400, map[string]string{"error": "Unexpected or repeated upload field"})
			return
		}
		seen[name] = true
		if name == "backup" {
			n, err := io.Copy(file, io.LimitReader(part, maxBackupBytes+1))
			if err != nil {
				part.Close()
				a.uploadError(w, err)
				return
			}
			if n == 0 {
				part.Close()
				writeJSON(w, 400, map[string]string{"error": "Backup file must not be empty"})
				return
			}
			if n > maxBackupBytes {
				part.Close()
				writeJSON(w, 413, map[string]string{"error": "Backup upload exceeds 128 MiB"})
				return
			}
		} else {
			value, err := io.ReadAll(io.LimitReader(part, 1025))
			if err != nil {
				part.Close()
				a.uploadError(w, err)
				return
			}
			if len(value) > 1024 {
				part.Close()
				writeJSON(w, 400, map[string]string{"error": "Upload field is too long"})
				return
			}
			switch name {
			case "password":
				password = string(value)
			case "confirmation":
				confirmation = string(value)
			}
		}
		part.Close()
	}
	// Drain epilogue too, preserving the bound for chunked multipart requests.
	if _, err := io.Copy(io.Discard, r.Body); err != nil {
		a.uploadError(w, err)
		return
	}
	if !seen["backup"] || confirmation != "RESTORE" {
		writeJSON(w, 400, map[string]string{"error": "Choose a Go Click backup and type RESTORE to confirm"})
		return
	}
	if err := file.Close(); err != nil {
		a.internalError(w, r, "close database upload", err)
		return
	}
	r, cancel := adminDeadline(w, r)
	defer cancel()
	// Uploads can outlive a password reset, demotion, logout, or another restore.
	// Verify the current session and password before queuing exclusive access,
	// then check the session again once all earlier requests have drained.
	a.requireAdmin(func(w http.ResponseWriter, r *http.Request) {
		if !a.checkAdminPassword(w, r, password, "backup_restore") {
			return
		}
		if err := r.Context().Err(); err != nil {
			a.internalError(w, r, "queue database restore", err)
			return
		}
		verified := userFromContext(r.Context())
		a.requestGate.Lock()
		defer a.requestGate.Unlock()
		a.requireAdmin(func(w http.ResponseWriter, r *http.Request) {
			actor := userFromContext(r.Context())
			if actor.PasswordHash != verified.PasswordHash || !actor.UpdatedAt.Equal(verified.UpdatedAt) {
				clearSessionHeaders(w)
				writeJSON(w, 403, map[string]string{"error": "Account changed during recovery. Sign in again."})
				return
			}
			a.restoreUpload(w, r, file.Name(), actor)
		})(w, r)
	})(w, r)
}

func (a *App) restoreUpload(w http.ResponseWriter, r *http.Request, path string, actor store.User) {
	result, err := a.store.Restore(r.Context(), path, a.backupDir, actor, a.now())
	if err != nil {
		if result.RecoveryBackup != "" {
			a.logger.Warn("database restore failed after creating recovery snapshot", "actor_id", actor.ID, "recovery_backup", result.RecoveryBackup, "error", err)
		}
		if errors.Is(err, store.ErrCredentialsChanged) {
			clearSessionHeaders(w)
			writeJSON(w, 403, map[string]string{"error": "Account changed during recovery. Sign in again."})
			return
		}
		auditCtx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Second)
		defer cancel()
		if auditErr := a.store.RecordAdminAudit(auditCtx, actor, "backup_restore", "failed", "Restore did not commit", a.now()); auditErr != nil {
			a.logger.Error("audit failed restore", "error", auditErr)
		}
		if errors.Is(err, store.ErrInvalidBackup) {
			writeJSON(w, 422, map[string]string{"error": err.Error()})
			return
		}
		a.internalError(w, r, "restore backup", err)
		return
	}
	a.logger.Info("database restored", "actor_id", actor.ID, "recovery_backup", result.RecoveryBackup, "users", result.Users, "entities", result.Entities)
	a.clearSessionCookie(w)
	writeJSON(w, 200, result)
}

func (a *App) uploadError(w http.ResponseWriter, err error) {
	if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
		writeJSON(w, 413, map[string]string{"error": "Backup upload exceeds 128 MiB"})
	} else {
		writeJSON(w, 400, map[string]string{"error": "Incomplete or invalid backup upload"})
	}
}
