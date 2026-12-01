//go:build windows

package main

import (
	"context"
	"fmt"
	"os/exec"
	"strings"
	"time"
)

// printerStatus reads the Print Spooler service state and, if a printer is configured,
// its status from PowerShell's Get-Printer.
func printerStatus(ctx context.Context, printers []string) (string, string) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()

	spooler := "unknown"
	if out, err := exec.CommandContext(ctx, "sc", "query", "spooler").Output(); err == nil {
		s := string(out)
		switch {
		case strings.Contains(s, "RUNNING"):
			spooler = "running"
		case strings.Contains(s, "STOPPED"):
			spooler = "stopped"
		}
	}
	if len(printers) == 0 {
		return "", spooler
	}
	out, err := exec.CommandContext(ctx, "powershell", "-NoProfile", "-Command",
		"(Get-Printer -Name '"+strings.ReplaceAll(printers[0], "'", "''")+"').PrinterStatus").Output()
	if err != nil {
		return "unknown", spooler
	}
	switch strings.ToLower(strings.TrimSpace(string(out))) {
	case "normal", "idle":
		return "idle", spooler
	case "printing":
		return "printing", spooler
	case "offline", "error", "paperout", "paperjam", "dooropen", "notavailable":
		return "error", spooler
	}
	return "unknown", spooler
}

// printJobs lists the ids of jobs waiting in the printer's queue (Get-PrintJob). ok is false when
// the queue can't be read.
func printJobs(ctx context.Context, printer string) ([]string, bool) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "powershell", "-NoProfile", "-Command",
		"(Get-PrintJob -PrinterName '"+strings.ReplaceAll(printer, "'", "''")+"' -ErrorAction Stop).Id").Output()
	if err != nil {
		return nil, false
	}
	var ids []string
	for _, line := range strings.Split(string(out), "\n") {
		if id := strings.TrimSpace(line); id != "" {
			ids = append(ids, id)
		}
	}
	return ids, true
}

// cancelAllJobs clears a printer's queue (S4c, only after an operator approved it).
func cancelAllJobs(ctx context.Context, printer string) (string, error) {
	out, err := exec.CommandContext(ctx, "powershell", "-NoProfile", "-Command",
		"Get-PrintJob -PrinterName '"+strings.ReplaceAll(printer, "'", "''")+"' | Remove-PrintJob").CombinedOutput()
	if err != nil {
		return strings.TrimSpace(string(out)), err
	}
	return "cleared the queue of " + printer, nil
}

// printTestReceipt prints a short test receipt. Windows gives no job id from Out-Printer, so the
// id is the printer name and completion means the queue has emptied.
func printTestReceipt(ctx context.Context, printer string) (string, error) {
	out, err := exec.CommandContext(ctx, "powershell", "-NoProfile", "-Command",
		"'StackLens test receipt "+time.Now().Format(time.RFC3339)+"' | Out-Printer -Name '"+strings.ReplaceAll(printer, "'", "''")+"'").CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("Out-Printer: %v %s", err, strings.TrimSpace(string(out)))
	}
	return printer, nil
}

func jobCompleted(ctx context.Context, printer, _ string) bool {
	jobs, ok := printJobs(ctx, printer)
	return ok && len(jobs) == 0
}
