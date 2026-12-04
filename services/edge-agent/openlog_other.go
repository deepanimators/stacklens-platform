//go:build !windows

package main

import "os"

// openShared opens a file the kiosk app is writing, for reading. On Linux and macOS an open file
// never stops another process renaming or deleting it, so os.Open is enough.
func openShared(path string) (*os.File, error) {
	return os.Open(path)
}
