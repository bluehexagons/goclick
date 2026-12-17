package main

import (
	"bytes"
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bluehexagons/goclick/internal/store"
	"golang.org/x/crypto/bcrypt"
)

func TestOperatorPasswordCommandDoesNotGrantAccessOrExposeSecrets(t *testing.T) {
	path := filepath.Join(t.TempDir(), "test.db")
	db, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	u, err := db.CreateUser(context.Background(), "imported_player", nil, "locked hash", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	db.Close()
	args := []string{"-database", path, "-username", u.Username, "-password-stdin"}
	var out, errOut bytes.Buffer
	password := "new-long-password"
	if status := runWithInput(args, strings.NewReader(password+"\n"), &out, &errOut); status != 0 {
		t.Fatalf("password command %d: %s", status, errOut.String())
	}
	if strings.Contains(out.String()+errOut.String(), password) {
		t.Fatal("command printed the password")
	}
	db, err = store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	u, err = db.UserByID(context.Background(), u.ID)
	if err != nil || u.Admin || bcrypt.CompareHashAndPassword([]byte(u.PasswordHash), []byte(password)) != nil {
		t.Fatal("password command changed role or failed")
	}
	if status := runWithInput(args, strings.NewReader("new-password\nsecond-password\n"), &out, &errOut); status != 2 {
		t.Fatal("accepted multiple password lines")
	}
	if status := runWithInput(append(args, "-revoke"), strings.NewReader(password), &out, &errOut); status != 2 {
		t.Fatal("accepted combined role/password mutation")
	}

	// Devices that are not terminals, such as /dev/null, are read as lines.
	device, err := os.Open(os.DevNull)
	if err != nil {
		t.Fatal(err)
	}
	defer device.Close()
	errOut.Reset()
	if status := runWithInput(args, device, &out, &errOut); status != 2 || !strings.Contains(errOut.String(), "Read a password") {
		t.Fatalf("read a password from an empty device: %d %s", status, errOut.String())
	}
	file := filepath.Join(t.TempDir(), "password")
	if err := os.WriteFile(file, []byte("file-supplied-password\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	redirected, err := os.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer redirected.Close()
	if status := runWithInput(args, redirected, &out, &errOut); status != 0 {
		t.Fatalf("redirected password file %d: %s", status, errOut.String())
	}
}

func TestBootstrapAdminCommand(t *testing.T) {
	path := filepath.Join(t.TempDir(), "goclick.db")
	db, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	user, err := db.CreateUser(context.Background(), "first_admin", nil, "test hash", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	db.Close()
	var out, errOut bytes.Buffer
	if status := run([]string{"-database", path, "-username", user.Username}, &out, &errOut); status != 0 {
		t.Fatalf("command status=%d error=%s", status, errOut.String())
	}
	db, err = store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	user, err = db.UserByID(context.Background(), user.ID)
	if err != nil || !user.Admin {
		t.Fatalf("admin user: %+v %v", user, err)
	}
	if status := run([]string{"-database", path, "-user-id", "1", "-revoke"}, &out, &errOut); status == 0 {
		t.Fatal("command revoked last admin")
	}
	if !strings.Contains(out.String(), "/admin") {
		t.Fatal("command omitted access instructions")
	}
}

func TestBootstrapRejectsMissingDatabaseAndAmbiguousSelector(t *testing.T) {
	path := filepath.Join(t.TempDir(), "missing.db")
	var out bytes.Buffer
	if run([]string{"-database", path, "-username", "missing"}, &out, &out) == 0 {
		t.Fatal("accepted missing database")
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("created an unintended database")
	}
	if run([]string{"-user-id", "1", "-username", "player"}, &out, &out) != 2 {
		t.Fatal("accepted ambiguous selectors")
	}
}

type readerFunc func([]byte) (int, error)

func (read readerFunc) Read(p []byte) (int, error) { return read(p) }

func TestOperatorPasswordDeadlineStartsAfterInput(t *testing.T) {
	path := filepath.Join(t.TempDir(), "test.db")
	db, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	u, err := db.CreateUser(context.Background(), "slow_typist", nil, "locked hash", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	db.Close()
	input := strings.NewReader("slowly-typed-password\n")
	finished := false
	slowTerminal := readerFunc(func(p []byte) (int, error) {
		n, err := input.Read(p)
		finished = err != nil
		return n, err
	})
	original := newOperationContext
	t.Cleanup(func() { newOperationContext = original })
	newOperationContext = func() (context.Context, context.CancelFunc) {
		if !finished {
			t.Error("operation deadline started before the password was read")
		}
		return original()
	}
	var out, errOut bytes.Buffer
	args := []string{"-database", path, "-username", u.Username, "-password-stdin"}
	if status := runWithInput(args, slowTerminal, &out, &errOut); status != 0 {
		t.Fatalf("password command %d: %s", status, errOut.String())
	}
}

func TestOperatorPasswordPromptsWithoutEchoAtTerminal(t *testing.T) {
	path := filepath.Join(t.TempDir(), "test.db")
	db, err := store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	u, err := db.CreateUser(context.Background(), "terminal_operator", nil, "locked hash", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	db.Close()
	original := hiddenPasswordReader
	t.Cleanup(func() { hiddenPasswordReader = original })
	var entries []string
	reads := 0
	hiddenPasswordReader = func(io.Reader, io.Writer) (func() ([]byte, error), bool) {
		return func() ([]byte, error) {
			if reads == len(entries) {
				return nil, io.EOF
			}
			reads++
			return []byte(entries[reads-1]), nil
		}, true
	}
	originalContext := newOperationContext
	t.Cleanup(func() { newOperationContext = originalContext })
	newOperationContext = func() (context.Context, context.CancelFunc) {
		if reads != len(entries) {
			t.Error("operation deadline started before the password was confirmed")
		}
		return originalContext()
	}
	args := []string{"-database", path, "-username", u.Username, "-password-stdin"}
	for _, test := range []struct {
		entries []string
		message string
	}{
		{[]string{"typed-password", "typed-passwort"}, "do not match"},
		{[]string{"short"}, "8–72 bytes"},
		{[]string{"typed-password"}, "Read password: EOF"},
	} {
		entries, reads = test.entries, 0
		var out, errOut bytes.Buffer
		if status := runWithInput(args, strings.NewReader(""), &out, &errOut); status != 2 || !strings.Contains(errOut.String(), test.message) {
			t.Fatalf("%v: %d %q", test.entries, status, errOut.String())
		}
	}
	db, err = store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if u, err = db.UserByID(context.Background(), u.ID); err != nil || u.PasswordHash != "locked hash" {
		t.Fatal("a rejected prompt changed the password")
	}
	db.Close()

	entries, reads = []string{"typed-password", "typed-password"}, 0
	var out, errOut bytes.Buffer
	if status := runWithInput(args, strings.NewReader(""), &out, &errOut); status != 0 {
		t.Fatalf("prompted password %d: %s", status, errOut.String())
	}
	if !strings.Contains(errOut.String(), "New password: ") || !strings.Contains(errOut.String(), "Repeat password: ") || strings.Contains(out.String()+errOut.String(), "typed-password") {
		t.Fatalf("prompt output %q %q", out.String(), errOut.String())
	}
	db, err = store.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	u, err = db.UserByID(context.Background(), u.ID)
	if err != nil || u.Admin || bcrypt.CompareHashAndPassword([]byte(u.PasswordHash), []byte("typed-password")) != nil {
		t.Fatal("prompted password was not set")
	}
}
