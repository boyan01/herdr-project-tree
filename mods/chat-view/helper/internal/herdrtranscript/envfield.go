package herdrtranscript

import (
	"strings"
	"unicode/utf8"
)

// isJSSpace is a rune of jsS: JS's \s.
func isJSSpace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff:
		return true
	}
	return r >= 0x2000 && r <= 0x200a
}

// envValue is /(?:^|\s)(?:K1|K2…)(\S+)/ (each key with its "="): the value
// of the first assignment to one of keys that begins the text or follows
// a space and has one, as the regexp finds it. ok is false for none.
//
// The ps scans read an agent's command line followed by its environment,
// 2–3 KB a process; their regexps spent 40 µs a line on each key.
func envValue(s string, keys ...string) (value string, ok bool) {
	at := -1
	for _, key := range keys {
		for from := 0; ; {
			i := strings.Index(s[from:], key)
			if i < 0 {
				break
			}
			i += from
			if at >= 0 && i > at {
				break
			}
			if r, _ := utf8.DecodeLastRuneInString(s[:i]); i == 0 || isJSSpace(r) {
				j := i + len(key)
				k := j
				for k < len(s) {
					r, w := utf8.DecodeRuneInString(s[k:])
					if isJSSpace(r) {
						break
					}
					k += w
				}
				if k > j {
					value, at = s[j:k], i
					break
				}
			}
			from = i + 1
		}
	}
	return value, at >= 0
}

// hasFoldResume reports [Rr][Ee][Ss][Uu][Mm][Ee] somewhere in s; it may
// also say so for a few other bytes, never miss one.
func hasFoldResume(s string) bool {
	for i := 0; i+6 <= len(s); i++ {
		if s[i]|0x20 == 'r' && s[i+1]|0x20 == 'e' && s[i+2]|0x20 == 's' && s[i+3]|0x20 == 'u' && s[i+4]|0x20 == 'm' && s[i+5]|0x20 == 'e' {
			return true
		}
	}
	return false
}
