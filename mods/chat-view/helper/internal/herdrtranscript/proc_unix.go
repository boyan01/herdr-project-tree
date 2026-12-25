//go:build !windows

package herdrtranscript

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"syscall"
	"time"
)

// pidAlive is process.kill(pid, 0): EPERM is a process another user runs.
func pidAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	err := syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}

// readProcess is readProcess: macOS `ps -E`, Linux's /proc files.
func readProcess(pid int) *Process {
	switch runtime.GOOS {
	case "darwin":
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		out, _ := exec.CommandContext(ctx, "ps", "-ww", "-E", "-o", "command=", "-p", strconv.Itoa(pid)).Output()
		if len(out) > 4*1024*1024 {
			return nil // past maxBuffer execFile kills ps and keeps nothing worth reading
		}
		line := trim(decode(out))
		if line == "" {
			return nil
		}
		return ParseProcessLine(line)
	case "linux":
		environ, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/environ")
		if err != nil {
			return nil
		}
		cmdline, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/cmdline")
		if err != nil {
			return nil
		}
		return ParseProcFiles(decode(environ), decode(cmdline))
	}
	return nil
}
