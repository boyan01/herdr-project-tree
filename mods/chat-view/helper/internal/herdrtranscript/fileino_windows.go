package herdrtranscript

import "os"

// fileIno is fs.Stats.ino where Go's FileInfo has none: 0. It only goes
// into stamps a database's writes are told by, with its time, size and
// data_version.
func fileIno(os.FileInfo) uint64 { return 0 }
