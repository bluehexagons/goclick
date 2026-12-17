package main

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"strings"
	"time"

	"github.com/bluehexagons/goclick/internal/store"
	"golang.org/x/term"
)

func main() { os.Exit(runWithInput(os.Args[1:], os.Stdin, os.Stdout, os.Stderr)) }

// newOperationContext bounds database work. It starts only after operator input
// has been read.
var newOperationContext = func() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), 30*time.Second)
}

func run(args []string, out, errOut io.Writer) int {
	return runWithInput(args, strings.NewReader(""), out, errOut)
}

func runWithInput(args []string, input io.Reader, out, errOut io.Writer) int {
	flags := flag.NewFlagSet("admin", flag.ContinueOnError)
	flags.SetOutput(errOut)
	defaultPath := os.Getenv("GOCLICK_DATABASE")
	if defaultPath == "" {
		defaultPath = "data/goclick.db"
	}
	path := flags.String("database", defaultPath, "existing Go Click SQLite database")
	id := flags.Int64("user-id", 0, "existing user ID")
	username := flags.String("username", "", "existing username (exact match)")
	revoke := flags.Bool("revoke", false, "revoke access instead of granting it")
	passwordStdin := flags.Bool("password-stdin", false, "set a new password from one line on stdin, or prompt without echo at a terminal; does not change admin role")
	if err := flags.Parse(args); err != nil {
		return 2
	}
	if flags.NArg() != 0 || (*id <= 0 && *username == "") || (*id != 0 && *username != "") || *id < 0 {
		fmt.Fprintln(errOut, "Specify exactly one of -user-id or -username. Create the account through signup first.")
		return 2
	}
	if *passwordStdin && *revoke {
		fmt.Fprintln(errOut, "Password setup and role changes must be separate commands.")
		return 2
	}
	info, err := os.Stat(*path)
	if err != nil || !info.Mode().IsRegular() {
		fmt.Fprintln(errOut, "Database must be an existing regular file; refusing to create a new database.")
		return 1
	}
	var password string
	if *passwordStdin {
		// Read before opening the database so interactive entry neither holds
		// the database open nor consumes the operation deadline.
		status := 0
		if read, ok := hiddenPasswordReader(input, errOut); ok {
			password, status = promptPassword(read, errOut)
		} else {
			password, status = readPasswordLine(input, errOut)
		}
		if status != 0 {
			return status
		}
	}
	database, err := store.Open(*path)
	if err != nil {
		fmt.Fprintln(errOut, "Open database:", err)
		return 1
	}
	defer database.Close()
	ctx, cancel := newOperationContext()
	defer cancel()
	if *username != "" {
		user, err := database.UserByUsername(ctx, *username)
		if err != nil {
			if errors.Is(err, store.ErrNotFound) {
				fmt.Fprintln(errOut, "No account with that exact username.")
			} else {
				fmt.Fprintln(errOut, "Look up user:", err)
			}
			return 1
		}
		if user.Username != *username {
			fmt.Fprintln(errOut, "No account with that exact username.")
			return 1
		}
		*id = user.ID
	}
	if *passwordStdin {
		if err := database.SetPassword(ctx, *id, password, time.Now()); err != nil {
			fmt.Fprintln(errOut, "Set password:", err)
			return 1
		}
		fmt.Fprintf(out, "Password set for user %d. Existing sessions revoked; admin role unchanged.\n", *id)
		return 0
	}
	if err := database.SetAdmin(ctx, *id, !*revoke, time.Now()); err != nil {
		fmt.Fprintln(errOut, "Update admin access:", err)
		return 1
	}
	fmt.Fprintf(out, "Admin access for user %d is now %t. Sign in again, then open /admin.\n", *id, !*revoke)
	return 0
}

// hiddenPasswordReader returns a reader for a line typed without echo when
// input is a terminal. Pipes, files and other devices are read as lines.
var hiddenPasswordReader = func(input io.Reader, errOut io.Writer) (func() ([]byte, error), bool) {
	file, ok := input.(*os.File)
	if !ok || !term.IsTerminal(int(file.Fd())) {
		return nil, false
	}
	fd := int(file.Fd())
	return func() ([]byte, error) {
		state, err := term.GetState(fd)
		if err != nil {
			return nil, err
		}
		// Ctrl-C would otherwise end the process with echo still off.
		interrupts := make(chan os.Signal, 1)
		signal.Notify(interrupts, os.Interrupt)
		done := make(chan struct{})
		defer func() {
			signal.Stop(interrupts)
			close(done)
		}()
		go func() {
			select {
			case <-interrupts:
				_ = term.Restore(fd, state)
				fmt.Fprintln(errOut)
				os.Exit(130)
			case <-done:
			}
		}()
		return term.ReadPassword(fd)
	}, true
}

// promptPassword asks twice, since the operator cannot see what they type.
func promptPassword(read func() ([]byte, error), errOut io.Writer) (string, int) {
	var entries [2][]byte
	for i, prompt := range []string{"New password: ", "Repeat password: "} {
		fmt.Fprint(errOut, prompt)
		entry, err := read()
		fmt.Fprintln(errOut)
		if err != nil {
			fmt.Fprintln(errOut, "Read password:", err)
			return "", 2
		}
		if i == 0 && (len(entry) < 8 || len(entry) > 72) {
			fmt.Fprintln(errOut, "Password must be 8–72 bytes.")
			return "", 2
		}
		entries[i] = entry
	}
	if !bytes.Equal(entries[0], entries[1]) {
		fmt.Fprintln(errOut, "Passwords do not match.")
		return "", 2
	}
	return string(entries[0]), 0
}

func readPasswordLine(input io.Reader, errOut io.Writer) (string, int) {
	scanner := bufio.NewScanner(input)
	scanner.Buffer(make([]byte, 128), 1024)
	if !scanner.Scan() {
		fmt.Fprintln(errOut, "Read a password from stdin (8–72 bytes).")
		return "", 2
	}
	password := scanner.Text()
	if scanner.Scan() || scanner.Err() != nil {
		fmt.Fprintln(errOut, "Provide exactly one password line.")
		return "", 2
	}
	return password, 0
}
