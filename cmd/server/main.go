package main

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"github.com/bluehexagons/goclick/internal/store"
	"github.com/bluehexagons/goclick/internal/webapp"
)

func main() { os.Exit(run()) }

func run() int {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	databasePath := env("GOCLICK_DATABASE", "data/goclick.db")
	database, err := store.Open(databasePath)
	if err != nil {
		logger.Error("open database", "error", err)
		return 1
	}
	defer database.Close()

	secureCookies, err := strconv.ParseBool(env("GOCLICK_SECURE_COOKIES", "false"))
	if err != nil {
		logger.Error("parse GOCLICK_SECURE_COOKIES", "error", err)
		return 1
	}
	trustProxy, err := strconv.ParseBool(env("GOCLICK_TRUST_PROXY", "false"))
	if err != nil {
		logger.Error("parse GOCLICK_TRUST_PROXY", "error", err)
		return 1
	}
	passwordConcurrency, err := strconv.Atoi(env("GOCLICK_PASSWORD_CONCURRENCY", "0"))
	if err != nil {
		logger.Error("parse GOCLICK_PASSWORD_CONCURRENCY", "error", err)
		return 1
	}
	clicksPerMinute, err := strconv.Atoi(env("GOCLICK_CLICKS_PER_MINUTE", "320"))
	if err != nil {
		logger.Error("parse GOCLICK_CLICKS_PER_MINUTE", "error", err)
		return 1
	}
	clicksPerIPMinute, err := strconv.Atoi(env("GOCLICK_CLICKS_PER_IP_MINUTE", "360"))
	if err != nil {
		logger.Error("parse GOCLICK_CLICKS_PER_IP_MINUTE", "error", err)
		return 1
	}
	app, err := webapp.New(database, webapp.Config{
		SecureCookies:       secureCookies,
		ClicksPerMinute:     clicksPerMinute,
		ClicksPerIPMinute:   clicksPerIPMinute,
		TrustProxy:          trustProxy,
		Logger:              logger,
		BackupDir:           env("GOCLICK_BACKUP_DIR", filepath.Join(filepath.Dir(databasePath), "backups")),
		PasswordConcurrency: passwordConcurrency,
	})
	if err != nil {
		logger.Error("create application", "error", err)
		return 1
	}

	shutdownSignals, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	reaperContext, stopReaper := context.WithCancel(shutdownSignals)
	reaperDone := make(chan struct{})
	go func() {
		defer close(reaperDone)
		reapExpiredSessions(reaperContext, database, logger, 24*time.Hour, time.Now)
	}()
	defer func() {
		stopReaper()
		<-reaperDone
	}()

	server := &http.Server{
		Addr:              env("GOCLICK_ADDR", ":8080"),
		Handler:           app.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}

	listener, err := net.Listen("tcp", server.Addr)
	if err != nil {
		logger.Error("listen", "error", err)
		return 1
	}
	logger.Info("Go Click listening", "address", listener.Addr().String(), "database", databasePath, "secure_cookies", secureCookies, "trust_proxy", trustProxy)
	if err := serve(shutdownSignals, server, listener, logger); err != nil {
		logger.Error("serve", "error", err)
		return 1
	}
	return 0
}

// Serve returns as soon as Shutdown closes the listener. Wait for Shutdown to
// finish draining handlers before main closes the store and exits.
func serve(ctx context.Context, server *http.Server, listener net.Listener, logger *slog.Logger) error {
	return serveWithTimeout(ctx, server, listener, logger, 10*time.Second)
}

func serveWithTimeout(ctx context.Context, server *http.Server, listener net.Listener, logger *slog.Logger, shutdownTimeout time.Duration) error {
	shutdownDone := make(chan struct{})
	serveDone := make(chan struct{})
	var shutdownErr error
	go func() {
		defer close(shutdownDone)
		select {
		case <-ctx.Done():
		case <-serveDone:
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
		defer cancel()
		if err := server.Shutdown(ctx); err != nil {
			shutdownErr = err
			logger.Error("graceful shutdown", "error", err)
			if err := server.Close(); err != nil {
				logger.Error("close server", "error", err)
			}
		}
	}()

	err := server.Serve(listener)
	close(serveDone)
	<-shutdownDone
	if errors.Is(err, http.ErrServerClosed) {
		return shutdownErr
	}
	return err
}

type expiredSessionStore interface {
	DeleteExpiredSessions(context.Context, time.Time) error
}

func reapExpiredSessions(
	ctx context.Context,
	database expiredSessionStore,
	logger *slog.Logger,
	interval time.Duration,
	now func() time.Time,
) {
	cleanup := func() {
		cleanupContext, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		if err := database.DeleteExpiredSessions(cleanupContext, now()); err != nil && ctx.Err() == nil {
			logger.Warn("clean expired sessions", "error", err)
		}
	}

	cleanup()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			cleanup()
		}
	}
}

func env(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}
