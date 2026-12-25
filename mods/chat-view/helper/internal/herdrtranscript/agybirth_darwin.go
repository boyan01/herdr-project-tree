package herdrtranscript

import (
	"os"
	"syscall"
)

// fileBirthMs is fs.Stats.birthtimeMs, 0 when unknown.
func fileBirthMs(_ *os.File, fi os.FileInfo) float64 {
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		return float64(st.Birthtimespec.Sec)*1e3 + float64(st.Birthtimespec.Nsec)/1e6
	}
	return 0
}
