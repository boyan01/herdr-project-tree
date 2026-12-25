package herdrtranscript

import "os"

// FileBirthMs is fs.statSync(path).birthtimeMs: when the file was made
// (ms), 0 when unknown.
func FileBirthMs(path string) float64 {
	f, err := os.Open(path)
	if err != nil {
		return 0
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return 0
	}
	return fileBirthMs(f, fi)
}
