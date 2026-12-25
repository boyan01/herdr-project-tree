package nodepath

import "runtime"

// Basename is path.basename (no suffix) on this OS.
func Basename(p string) string {
	if runtime.GOOS == "windows" {
		return Win32Basename(p)
	}
	return PosixBasename(p)
}

// Win32Basename is path.win32.basename (Node 22, no suffix): either
// separator, trailing separators dropped, and a drive letter in front
// ("C:") never part of the name. Separators are ASCII, so walking bytes
// cuts where Node's UTF-16 walk does.
func Win32Basename(p string) string {
	return basename(p, isSepWin32, len(p) >= 2 && isDriveLetter(p[0]) && p[1] == ':')
}

// PosixBasename is path.posix.basename (Node 22, no suffix).
func PosixBasename(p string) string {
	return basename(p, func(c byte) bool { return c == '/' }, false)
}

func basename(p string, isSep func(byte) bool, drive bool) string {
	floor := 0
	if drive {
		floor = 2
	}
	end := len(p)
	for end > floor && isSep(p[end-1]) {
		end--
	}
	start := end
	for start > floor && !isSep(p[start-1]) {
		start--
	}
	return p[start:end]
}
