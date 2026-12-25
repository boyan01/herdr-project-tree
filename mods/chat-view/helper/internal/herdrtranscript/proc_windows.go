//go:build windows

package herdrtranscript

import (
	"errors"
	"syscall"
)

const stillActive = 259

// pidAlive is process.kill(pid, 0), as libuv does it on Windows: a process
// it may not open (access denied, EPERM) runs; one it opens runs until it
// has an exit code.
func pidAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	const queryLimited = 0x1000 // PROCESS_QUERY_LIMITED_INFORMATION
	h, err := syscall.OpenProcess(queryLimited, false, uint32(pid))
	if err != nil {
		return errors.Is(err, syscall.ERROR_ACCESS_DENIED)
	}
	defer syscall.CloseHandle(h)
	var code uint32
	if err := syscall.GetExitCodeProcess(h, &code); err != nil {
		return false
	}
	return code == stillActive
}

// readProcess: Node reads no Claude's environment on Windows.
func readProcess(int) *Process { return nil }
