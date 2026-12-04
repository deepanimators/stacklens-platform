package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func appendLog(t *testing.T, path, text string) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString(text); err != nil {
		t.Fatal(err)
	}
	f.Close()
}

// collectLines gathers the lines the tailer sends until it has n or the wait runs out.
func collectLines(out <-chan AppErrorLine, n int, wait time.Duration) []string {
	var got []string
	deadline := time.After(wait)
	for len(got) < n {
		select {
		case l := <-out:
			got = append(got, l.Line)
		case <-deadline:
			return got
		}
	}
	return got
}

func TestTailAppLogRotation(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "app.log")
	appendLog(t, path, "2026-12-04 10:00:00 ERROR [Old] written before the agent started\n")

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	out := make(chan AppErrorLine, 50)
	go tailAppLog(ctx, func() string { return path }, out)
	time.Sleep(1500 * time.Millisecond) // the tailer opens the file at its end

	appendLog(t, path, "2026-12-04 10:00:01 INFO [Checkout] order 1 paid\n2026-12-04 10:00:02 ERROR [Payment] first (code A)\n")
	if got := collectLines(out, 1, 3*time.Second); len(got) != 1 || got[0] != "2026-12-04 10:00:02 ERROR [Payment] first (code A)" {
		t.Fatalf("new error line: got %q", got)
	}

	// Rotation by rename, the way NLog and log4net archive a log. The app writes to the old file
	// just before renaming it, the last line without a line end, and then starts a new file.
	// While the agent holds the file open the rename must succeed (on Windows this needs
	// FILE_SHARE_DELETE), and the lines written just before it must not be lost.
	appendLog(t, path, "2026-12-04 10:00:03 ERROR [Payment] just before rotation (code B)\n2026-12-04 10:00:04 FATAL [App] unfinished last line")
	if err := os.Rename(path, path+".1"); err != nil {
		t.Fatalf("the app couldn't rotate its log while the agent had it open: %v", err)
	}
	appendLog(t, path, "2026-12-04 10:00:05 ERROR [Printer] in the new file (code C)\n")
	got := collectLines(out, 3, 4*time.Second)
	want := []string{
		"2026-12-04 10:00:03 ERROR [Payment] just before rotation (code B)",
		"2026-12-04 10:00:04 FATAL [App] unfinished last line",
		"2026-12-04 10:00:05 ERROR [Printer] in the new file (code C)",
	}
	if len(got) != len(want) {
		t.Fatalf("after rotation: got %q, want %q", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("after rotation, line %d: got %q, want %q", i, got[i], want[i])
		}
	}

	// The archived file can be deleted while the agent may still have had it open.
	if err := os.Remove(path + ".1"); err != nil {
		t.Fatalf("the app couldn't delete its archived log: %v", err)
	}

	// Truncation: the file is emptied and written again from the start.
	if err := os.Truncate(path, 0); err != nil {
		t.Fatal(err)
	}
	appendLog(t, path, "2026-12-04 10:00:06 ERROR [Db] after truncation (code D)\n")
	if got := collectLines(out, 1, 3*time.Second); len(got) != 1 || got[0] != "2026-12-04 10:00:06 ERROR [Db] after truncation (code D)" {
		t.Fatalf("after truncation: got %q", got)
	}

	// Card data is redacted before a line leaves the kiosk.
	appendLog(t, path, "2026-12-04 10:00:07 ERROR [Payment] declined 4111 1111 1111 1111\n")
	if got := collectLines(out, 1, 3*time.Second); len(got) != 1 || got[0] == "2026-12-04 10:00:07 ERROR [Payment] declined 4111 1111 1111 1111" {
		t.Fatalf("card number not redacted: got %q", got)
	}
	if extra := collectLines(out, 1, 1500*time.Millisecond); len(extra) != 0 {
		t.Fatalf("unexpected extra lines: %q", extra)
	}
}
