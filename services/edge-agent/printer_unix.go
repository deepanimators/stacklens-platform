//go:build !windows

package main

import (
	"context"
	"fmt"
	"os/exec"
	"strings"
	"time"
)

// printerStatus uses CUPS (`lpstat`). Spooler: "running" or "stopped"; printer: "idle", "printing",
// "disabled" or "unknown". Empty strings mean CUPS isn't available on this machine.
func printerStatus(ctx context.Context, printers []string) (string, string) {
	if _, err := exec.LookPath("lpstat"); err != nil {
		return "", ""
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()

	spooler := "stopped"
	if out, err := exec.CommandContext(ctx, "lpstat", "-r").Output(); err == nil && strings.Contains(string(out), "is running") {
		spooler = "running"
	}
	if len(printers) == 0 {
		return "", spooler
	}
	out, err := exec.CommandContext(ctx, "lpstat", "-p", printers[0]).Output()
	if err != nil {
		return "unknown", spooler
	}
	s := strings.ToLower(string(out))
	switch {
	case strings.Contains(s, "disabled"):
		return "disabled", spooler
	case strings.Contains(s, "printing"):
		return "printing", spooler
	case strings.Contains(s, "idle"):
		return "idle", spooler
	}
	return "unknown", spooler
}

// printJobs lists the ids of jobs waiting in the printer's queue (`lpstat -o`). ok is false when
// the queue can't be read.
func printJobs(ctx context.Context, printer string) ([]string, bool) {
	if _, err := exec.LookPath("lpstat"); err != nil {
		return nil, false
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "lpstat", "-o", printer).Output()
	if err != nil {
		return nil, false
	}
	var ids []string
	for _, line := range strings.Split(string(out), "\n") {
		if f := strings.Fields(line); len(f) > 0 {
			ids = append(ids, f[0])
		}
	}
	return ids, true
}

// cancelAllJobs clears a printer's queue (S4c, only after an operator approved it).
func cancelAllJobs(ctx context.Context, printer string) (string, error) {
	out, err := exec.CommandContext(ctx, "cancel", "-a", printer).CombinedOutput()
	if err != nil {
		return strings.TrimSpace(string(out)), err
	}
	return "cleared the queue of " + printer, nil
}

// printTestReceipt prints a short test receipt and returns its job id.
func printTestReceipt(ctx context.Context, printer string) (string, error) {
	cmd := exec.CommandContext(ctx, "lp", "-d", printer, "-t", "StackLens test receipt")
	cmd.Stdin = strings.NewReader("StackLens test receipt\n" + time.Now().Format(time.RFC3339) + "\n\n\n")
	out, err := cmd.CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("lp: %v %s", err, strings.TrimSpace(string(out)))
	}
	// "request id is Receipt-42 (1 file(s))"
	f := strings.Fields(string(out))
	for i, w := range f {
		if w == "is" && i+1 < len(f) {
			return f[i+1], nil
		}
	}
	return "", fmt.Errorf("lp: no job id in %q", strings.TrimSpace(string(out)))
}

// jobCompleted reports whether a print job has finished printing ("ready" alone isn't enough, plan §5 rule 16).
func jobCompleted(ctx context.Context, printer, jobID string) bool {
	out, err := exec.CommandContext(ctx, "lpstat", "-W", "completed", "-o", printer).Output()
	if err != nil {
		return false
	}
	for _, line := range strings.Split(string(out), "\n") {
		if f := strings.Fields(line); len(f) > 0 && f[0] == jobID {
			return true
		}
	}
	return false
}
