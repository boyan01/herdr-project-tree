package nodepath

import "strings"

// Win32Normalize is path.win32.normalize (Node 22): separators turned into
// backslashes, "." and ".." folded, a trailing separator kept, with the
// UNC, device (`\\.\`, `\\?\`) and reserved-name (CON:, COM1:) roots and
// the CVE-2024-36139 guard Node applies. Indexes are bytes where Node's
// are UTF-16 units; every index taken is at an ASCII byte, so the two agree.
func Win32Normalize(path string) string {
	n := len(path)
	if n == 0 {
		return "."
	}
	rootEnd := 0
	device, hasDevice := "", false
	isAbsolute := false
	code := path[0]
	if n == 1 {
		if code == '/' {
			return `\`
		}
		return path
	}
	if isSepWin32(code) {
		isAbsolute = true
		if isSepWin32(path[1]) {
			j := 2
			last := j
			for j < n && !isSepWin32(path[j]) {
				j++
			}
			if j < n && j != last {
				firstPart := path[last:j]
				last = j
				for j < n && isSepWin32(path[j]) {
					j++
				}
				if j < n && j != last {
					last = j
					for j < n && !isSepWin32(path[j]) {
						j++
					}
					if j == n || j != last {
						switch {
						case firstPart == "." || firstPart == "?":
							device, hasDevice = `\\`+firstPart, true
							rootEnd = 4
							colon := strings.IndexByte(path, ':')
							possible := sliceJS(path, 4, colon+1)
							if isWindowsReservedName(possible, len(possible)-1) {
								device = `\\?\` + possible
								rootEnd = 4 + len(possible)
							}
						case j == n:
							return `\\` + firstPart + `\` + path[last:] + `\`
						default:
							device, hasDevice = `\\`+firstPart+`\`+path[last:j], true
							rootEnd = j
						}
					}
				}
			}
		} else {
			rootEnd = 1
		}
	} else {
		colon := strings.IndexByte(path, ':')
		if colon > 0 {
			if isDriveLetter(code) && colon == 1 {
				device, hasDevice = path[:2], true
				rootEnd = 2
				if n > 2 && isSepWin32(path[2]) {
					isAbsolute = true
					rootEnd = 3
				}
			} else if isWindowsReservedName(path, colon) {
				device, hasDevice = path[:colon+1], true
				rootEnd = colon + 1
			}
		}
	}
	tail := ""
	if rootEnd < n {
		tail = normalizeString(path[rootEnd:], !isAbsolute, '\\')
	}
	if tail == "" && !isAbsolute {
		tail = "."
	}
	if tail != "" && isSepWin32(path[n-1]) {
		tail += `\`
	}
	if !isAbsolute && !hasDevice && strings.Contains(path, ":") {
		if len(tail) >= 2 && isDriveLetter(tail[0]) && tail[1] == ':' {
			return `.\` + tail
		}
		for index := strings.IndexByte(path, ':'); index != -1; {
			if index == n-1 || isSepWin32(path[index+1]) {
				return `.\` + tail
			}
			next := strings.IndexByte(path[index+1:], ':')
			if next < 0 {
				break
			}
			index += 1 + next
		}
	}
	colon := strings.IndexByte(path, ':')
	if isWindowsReservedName(path, colon) {
		return `.\` + device + tail
	}
	if !hasDevice {
		if isAbsolute {
			return `\` + tail
		}
		return tail
	}
	if isAbsolute {
		return device + `\` + tail
	}
	return device + tail
}

// sliceJS is String.prototype.slice(start, end) for 0 <= start: an end
// below start gives "", one past the length stops there.
func sliceJS(s string, start, end int) string {
	if end > len(s) {
		end = len(s)
	}
	if start >= end {
		return ""
	}
	return s[start:end]
}

var windowsReservedNames = map[string]bool{
	"CON": true, "PRN": true, "AUX": true, "NUL": true,
	"COM1": true, "COM2": true, "COM3": true, "COM4": true, "COM5": true, "COM6": true, "COM7": true, "COM8": true, "COM9": true,
	"LPT1": true, "LPT2": true, "LPT3": true, "LPT4": true, "LPT5": true, "LPT6": true, "LPT7": true, "LPT8": true, "LPT9": true,
	"COM¹": true, "COM²": true, "COM³": true,
	"LPT¹": true, "LPT²": true, "LPT³": true,
}

// isWindowsReservedName is Node's: the path up to colonIndex, upper-cased,
// is a reserved device name. A colonIndex of -1 is slice(0, -1): all but
// the last unit.
func isWindowsReservedName(path string, colonIndex int) bool {
	var part string
	switch {
	case colonIndex < 0:
		part = sliceToLastUnit(path)
	default:
		part = sliceJS(path, 0, colonIndex)
	}
	if len(part) > 5 { // longer than any name ("COM¹" is five bytes)
		return false
	}
	return windowsReservedNames[strings.ToUpper(part)]
}

// sliceToLastUnit is slice(0, -1): the string without its last UTF-16 unit
// (a whole rune here; half a surrogate pair is never a reserved name).
func sliceToLastUnit(s string) string {
	if s == "" {
		return ""
	}
	r := []rune(s)
	if r[len(r)-1] > 0xffff {
		return "\x00" // the high surrogate left over: no name matches
	}
	return string(r[:len(r)-1])
}

// normalizeString is Node's: "." and ".." folded in a path without its
// root; allowAboveRoot keeps the ".." that climb past the start.
func normalizeString(path string, allowAboveRoot bool, sep byte) string {
	res := ""
	lastSegmentLength := 0
	lastSlash := -1
	dots := 0
	var code byte
	for i := 0; i <= len(path); i++ {
		if i < len(path) {
			code = path[i]
		} else if isSepWin32(code) {
			break
		} else {
			code = '/'
		}
		if isSepWin32(code) {
			if lastSlash == i-1 || dots == 1 {
				// nothing
			} else if dots == 2 {
				if len(res) < 2 || lastSegmentLength != 2 || res[len(res)-1] != '.' || res[len(res)-2] != '.' {
					if len(res) > 2 {
						lastSlashIndex := len(res) - lastSegmentLength - 1
						if lastSlashIndex == -1 {
							res = ""
							lastSegmentLength = 0
						} else {
							res = res[:lastSlashIndex]
							lastSegmentLength = len(res) - 1 - strings.LastIndexByte(res, sep)
						}
						lastSlash = i
						dots = 0
						continue
					} else if len(res) != 0 {
						res = ""
						lastSegmentLength = 0
						lastSlash = i
						dots = 0
						continue
					}
				}
				if allowAboveRoot {
					if len(res) > 0 {
						res += string(sep) + ".."
					} else {
						res = ".."
					}
					lastSegmentLength = 2
				}
			} else {
				if len(res) > 0 {
					res += string(sep) + path[lastSlash+1:i]
				} else {
					res = path[lastSlash+1 : i]
				}
				lastSegmentLength = i - lastSlash - 1
			}
			lastSlash = i
			dots = 0
		} else if code == '.' && dots != -1 {
			dots++
		} else {
			dots = -1
		}
	}
	return res
}
