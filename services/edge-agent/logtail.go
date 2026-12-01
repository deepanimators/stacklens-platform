package main

import (
	"bufio"
	"context"
	"io"
	"os"
	"regexp"
	"strings"
	"time"
)

var errorLine = regexp.MustCompile(`(?i)\b(error|fatal|exception|panic|critical)\b`)

// AppErrorLine is one error line read from the kiosk app's log.
type AppErrorLine struct {
	File string
	Line string
}

// tailAppLog follows the kiosk app's log file and reports lines that look like errors.
// It starts at the end of the file (no history), and copes with truncation and rotation.
func tailAppLog(ctx context.Context, path func() string, out chan<- AppErrorLine) {
	var (
		f       *os.File
		reader  *bufio.Reader
		current string
		offset  int64
		partial string
	)
	closeFile := func() {
		if f != nil {
			f.Close()
			f = nil
		}
	}
	defer closeFile()

	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}

		p := path()
		if p != current {
			closeFile()
			current, partial = p, ""
			if p == "" {
				continue
			}
		}
		if p == "" {
			continue
		}
		info, err := os.Stat(p)
		if err != nil {
			closeFile()
			continue
		}
		if f == nil {
			if f, err = os.Open(p); err != nil {
				f = nil
				continue
			}
			offset = info.Size() // start at the end: only new lines matter
			f.Seek(offset, io.SeekStart)
			reader = bufio.NewReader(f)
			continue
		}
		if fi, err := f.Stat(); err != nil || !os.SameFile(fi, info) || info.Size() < offset {
			// Rotated or truncated: reopen and read the new file from the start.
			closeFile()
			if f, err = os.Open(p); err != nil {
				f = nil
				continue
			}
			offset, partial = 0, ""
			reader = bufio.NewReader(f)
		}

		sent := 0
		for {
			chunk, err := reader.ReadString('\n')
			offset += int64(len(chunk))
			if err != nil {
				partial += chunk // incomplete line; finish it next time
				break
			}
			line := strings.TrimRight(partial+chunk, "\r\n")
			partial = ""
			if line == "" || !errorLine.MatchString(line) {
				continue
			}
			// Card and personal data never leave the kiosk in an app_error event (plan §6 phase 4).
			line, _ = redact(line)
			if len(line) > 1000 {
				line = line[:1000]
			}
			// At most 20 error events a second, so a log storm can't flood the buffer.
			if sent < 20 {
				select {
				case out <- AppErrorLine{File: p, Line: line}:
					sent++
				case <-ctx.Done():
					return
				}
			}
		}
	}
}
