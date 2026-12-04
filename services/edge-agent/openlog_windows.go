//go:build windows

package main

import (
	"os"

	"golang.org/x/sys/windows"
)

// openShared opens a file the kiosk app is writing, for reading, without getting in the app's way.
// os.Open on Windows doesn't share delete access, so while the agent held the log open the app
// couldn't rename or delete it, and its log rotation failed with "file in use". This opens it
// with FILE_SHARE_DELETE as well: the app can rotate the file, and the agent's handle follows the
// renamed file until it reopens the path.
func openShared(path string) (*os.File, error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, &os.PathError{Op: "open", Path: path, Err: err}
	}
	h, err := windows.CreateFile(p, windows.GENERIC_READ,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil, windows.OPEN_EXISTING, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		return nil, &os.PathError{Op: "open", Path: path, Err: err}
	}
	return os.NewFile(uintptr(h), path), nil
}
