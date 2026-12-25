//go:build !darwin

// Package macproc reads macOS's processes from the kernel; elsewhere ps
// and pgrep run.
package macproc

// Proc is one process.
type Proc struct {
	PID, PPID int
	Start     float64
	Zombie    bool
}

// Each is macOS's only.
func Each(func(Proc)) bool { return false }

// Command is macOS's only.
func Command(int) string { return "" }

// Grep is macOS's only.
func Grep([]string) (string, bool) { return "", false }
