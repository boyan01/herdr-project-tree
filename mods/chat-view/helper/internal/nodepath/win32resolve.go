package nodepath

import "strings"

// Win32Resolve is path.win32.resolve(args...) (Node 22) where the answer
// does not depend on the process: false where Node would reach for
// process.cwd() or the per-drive cwd (=C:) variable, that is, when the
// arguments leave no absolute path with a device (a rooted \x alone, a
// drive-relative C:x). Empty arguments are skipped, as in Node.
func Win32Resolve(args ...string) (string, bool) {
	resolvedDevice, resolvedTail := "", ""
	resolvedAbsolute := false
	done := false
	for i := len(args) - 1; i >= 0; i-- {
		path := args[i]
		n := len(path)
		if n == 0 {
			continue
		}
		rootEnd := 0
		device := ""
		isAbsolute := false
		code := path[0]
		if n == 1 {
			if isSepWin32(code) {
				rootEnd = 1
				isAbsolute = true
			}
		} else if isSepWin32(code) {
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
							if firstPart != "." && firstPart != "?" {
								device = `\\` + firstPart + `\` + path[last:j]
								rootEnd = j
							} else {
								device = `\\` + firstPart
								rootEnd = 4
							}
						}
					}
				}
			} else {
				rootEnd = 1
			}
		} else if isDriveLetter(code) && path[1] == ':' {
			device = path[:2]
			rootEnd = 2
			if n > 2 && isSepWin32(path[2]) {
				isAbsolute = true
				rootEnd = 3
			}
		}
		if device != "" {
			if resolvedDevice != "" {
				// Only a drive-relative C:x sets a device before an earlier
				// argument's: two ASCII drive letters, or never equal.
				if !strings.EqualFold(device, resolvedDevice) {
					continue
				}
			} else {
				resolvedDevice = device
			}
		}
		if resolvedAbsolute {
			if resolvedDevice != "" {
				done = true
				break
			}
		} else {
			resolvedTail = path[rootEnd:] + `\` + resolvedTail
			resolvedAbsolute = isAbsolute
			if isAbsolute && resolvedDevice != "" {
				done = true
				break
			}
		}
	}
	if !done {
		return "", false // Node goes on to process.cwd()
	}
	resolvedTail = normalizeString(resolvedTail, !resolvedAbsolute, '\\')
	return resolvedDevice + `\` + resolvedTail, true
}
