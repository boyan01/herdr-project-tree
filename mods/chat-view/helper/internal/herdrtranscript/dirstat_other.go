//go:build !darwin

package herdrtranscript

// statRollouts has no bulk read here: the finder lists and stats.
func statRollouts(dir string) ([]dirStat, bool) { return nil, false }
