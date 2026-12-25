//go:build !darwin && !linux && !windows

package herdrtranscript

import "os"

// fileBirthMs is fs.Stats.birthtimeMs, not read on this OS.
func fileBirthMs(_ *os.File, _ os.FileInfo) float64 { return 0 }
