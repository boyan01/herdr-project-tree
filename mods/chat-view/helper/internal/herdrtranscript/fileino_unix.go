//go:build !windows

package herdrtranscript

import (
	"os"
	"syscall"
)

// fileIno is fs.Stats.ino.
func fileIno(fi os.FileInfo) uint64 {
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		return uint64(st.Ino)
	}
	return 0
}
