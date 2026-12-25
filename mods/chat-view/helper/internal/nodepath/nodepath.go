// Package nodepath is Node's path module where Go's filepath answers
// differently: on Windows, Node's path.isAbsolute takes a path that starts
// with a separator ("\x", "/x", UNC "\\server\share") as absolute, and
// path.resolve puts the current drive in front of it, where Go's
// filepath.IsAbs wants a volume.
package nodepath

import (
	"path/filepath"
	"runtime"
	"strings"
)

// IsAbs is path.isAbsolute on this OS.
func IsAbs(p string) bool {
	if runtime.GOOS == "windows" {
		return isAbsWin32(p)
	}
	return isAbsPosix(p)
}

// isAbsPosix is path.posix.isAbsolute.
func isAbsPosix(p string) bool { return strings.HasPrefix(p, "/") }

// isAbsWin32 is path.win32.isAbsolute: a leading / or \ (UNC included), or
// a drive letter, a colon and a separator ("C:\x", "C:/x"; not "C:x").
func isAbsWin32(p string) bool {
	if p == "" {
		return false
	}
	if isSepWin32(p[0]) {
		return true
	}
	return len(p) > 2 && isDriveLetter(p[0]) && p[1] == ':' && isSepWin32(p[2])
}

func isSepWin32(c byte) bool { return c == '/' || c == '\\' }

func isDriveLetter(c byte) bool { return c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' }

// Resolve is path.resolve of a path IsAbs takes: cleaned (no trailing
// separator, "." and ".." folded), and on Windows a path rooted without a
// drive gets the current one, as Node takes it from process.cwd().
func Resolve(p string) string {
	if runtime.GOOS == "windows" && !filepath.IsAbs(p) {
		if a, err := filepath.Abs(p); err == nil {
			return a
		}
	}
	return filepath.Clean(p)
}
