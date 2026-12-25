package herdrtranscript

import (
	"os"
	"syscall"
)

// fileBirthMs is fs.Stats.birthtimeMs: the file's creation time.
func fileBirthMs(_ *os.File, fi os.FileInfo) float64 {
	if d, ok := fi.Sys().(*syscall.Win32FileAttributeData); ok {
		return float64(d.CreationTime.Nanoseconds()) / 1e6
	}
	return 0
}
