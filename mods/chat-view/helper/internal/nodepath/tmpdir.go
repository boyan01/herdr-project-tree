package nodepath

// Tmpdir is os.tmpdir() on goos, from getenv (process.env as that
// platform reads it). On Windows Node reads TEMP before TMP, where Go's
// os.TempDir (GetTempPath2) reads TMP first and falls back to the user
// profile, so a Go port writes its temp files where Node would.
func Tmpdir(goos string, getenv func(string) string) string {
	if goos == "windows" {
		p := getenv("TEMP")
		if p == "" {
			p = getenv("TMP")
		}
		if p == "" {
			root := getenv("SystemRoot")
			if root == "" {
				root = getenv("windir")
			}
			if root == "" {
				root = "undefined" // the JS concatenation of a missing variable
			}
			p = root + `\temp`
		}
		if len(p) > 1 && p[len(p)-1] == '\\' && p[len(p)-2] != ':' {
			p = p[:len(p)-1]
		}
		return p
	}
	for _, k := range []string{"TMPDIR", "TMP", "TEMP"} {
		if v := getenv(k); v != "" {
			if len(v) > 1 && v[len(v)-1] == '/' {
				v = v[:len(v)-1]
			}
			return v
		}
	}
	return "/tmp"
}
