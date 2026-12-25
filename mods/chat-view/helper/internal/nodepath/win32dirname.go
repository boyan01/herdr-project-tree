package nodepath

// Win32Join is path.win32.join(args...) (Node 22): the non-empty arguments
// joined with backslashes, a leading run of separators cut to two unless the
// first argument is itself a UNC-looking root, then Win32Normalize.
func Win32Join(args ...string) string {
	joined, firstPart, have := "", "", false
	for _, a := range args {
		if a == "" {
			continue
		}
		if !have {
			joined, firstPart, have = a, a, true
		} else {
			joined += `\` + a
		}
	}
	if !have {
		return "."
	}
	needsReplace := true
	slashCount := 0
	if isSepWin32(firstPart[0]) {
		slashCount++
		if n := len(firstPart); n > 1 && isSepWin32(firstPart[1]) {
			slashCount++
			if n > 2 {
				if isSepWin32(firstPart[2]) {
					slashCount++
				} else {
					needsReplace = false
				}
			}
		}
	}
	if needsReplace {
		for slashCount < len(joined) && isSepWin32(joined[slashCount]) {
			slashCount++
		}
		if slashCount >= 2 {
			joined = `\` + joined[slashCount:]
		}
	}
	return Win32Normalize(joined)
}

// Win32Dirname is path.win32.dirname (Node 22). Every index it cuts at is
// an ASCII separator or a root end, so bytes and UTF-16 units agree.
func Win32Dirname(path string) string {
	n := len(path)
	if n == 0 {
		return "."
	}
	rootEnd, offset := -1, 0
	code := path[0]
	if n == 1 {
		if isSepWin32(code) {
			return path
		}
		return "."
	}
	if isSepWin32(code) {
		rootEnd, offset = 1, 1
		if isSepWin32(path[1]) {
			j := 2
			last := j
			for j < n && !isSepWin32(path[j]) {
				j++
			}
			if j < n && j != last {
				last = j
				for j < n && isSepWin32(path[j]) {
					j++
				}
				if j < n && j != last {
					last = j
					for j < n && !isSepWin32(path[j]) {
						j++
					}
					if j == n {
						return path // a UNC root only
					}
					if j != last {
						rootEnd, offset = j+1, j+1
					}
				}
			}
		}
	} else if isDriveLetter(code) && path[1] == ':' {
		rootEnd = 2
		if n > 2 && isSepWin32(path[2]) {
			rootEnd = 3
		}
		offset = rootEnd
	}
	end := -1
	matchedSlash := true
	for i := n - 1; i >= offset; i-- {
		if isSepWin32(path[i]) {
			if !matchedSlash {
				end = i
				break
			}
		} else {
			matchedSlash = false
		}
	}
	if end == -1 {
		if rootEnd == -1 {
			return "."
		}
		end = rootEnd
	}
	return path[:end]
}
