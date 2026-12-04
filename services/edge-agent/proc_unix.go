//go:build !windows

package main

import (
	"os/exec"
	"syscall"
)

// detach puts the started app in its own process group, so it isn't stopped with the agent.
func detach(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
}
