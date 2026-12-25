package herdrtranscript

import (
	"os"

	"golang.org/x/sys/unix"
)

// fileBirthMs is fs.Stats.birthtimeMs: statx's btime, 0 when the file
// system keeps none.
func fileBirthMs(f *os.File, _ os.FileInfo) float64 {
	var stx unix.Statx_t
	if err := unix.Statx(int(f.Fd()), "", unix.AT_EMPTY_PATH, unix.STATX_BTIME, &stx); err != nil || stx.Mask&unix.STATX_BTIME == 0 {
		return 0
	}
	return float64(stx.Btime.Sec)*1e3 + float64(stx.Btime.Nsec)/1e6
}
