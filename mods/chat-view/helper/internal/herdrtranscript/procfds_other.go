//go:build !darwin

package herdrtranscript

// LsofOpenFiles: only macOS reads open files here; lsof runs elsewhere.
func LsofOpenFiles(args []string) (string, bool) { return "", false }
