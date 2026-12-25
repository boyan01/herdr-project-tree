//go:build !darwin

package herdrtranscript

// psEachPid is macOS's only (pseach_darwin.go): elsewhere ps runs as asked.
func psEachPid(args []string, one func(args []string) string) (string, bool) { return "", false }
