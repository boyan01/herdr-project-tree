package herdrtranscript

import (
	"bytes"
	"io"
	"log"
	"os"
	"runtime/debug"
	"sync"
)

// line-scan.ts: reading a transcript that keeps growing, a line at a time.
// A Claude Code session's JSONL runs to gigabytes; a scan reads what was
// added since it last read, a little at once and more in the background a
// chunk at a time, while the caller makes do without it.

const (
	// lineChunk is how much a scan reads at a time. (CHUNK was 4 MB: a
	// start's hundred-odd scans left that much garbage each.)
	lineChunk = 1 << 20
	// readAtOnce is READ_AT_ONCE: at most this much is read on the
	// caller's own turn; more in the background.
	readAtOnce = 8 << 20
)

// lineScan is a LineScan: one file's scan and the state its lines built.
// mu guards every field of lineScan and is never nested with lineScans.mu.
type lineScan[S any] struct {
	mu     sync.Mutex
	offset int64
	// rest is the line still being read, and restAt where it starts.
	rest   []byte
	restAt int64
	// midLine: the scan began mid-line, so what comes before the first
	// newline is not a line.
	midLine bool
	state   S
	// ready: read up to the end once, so the state is whole.
	ready bool
	// reading is closed when the read in the background is over.
	reading chan struct{}
	// saved is how far the scan was read when last written down (keepScan).
	saved int64
}

// lineScans is a scan cache (the Map of line-scan.ts), its files in the
// order they were first scanned; mu guards only m and order so scanning one
// transcript never blocks another.
type lineScans[S any] struct {
	mu     sync.Mutex
	m      map[string]*lineScan[S]
	order  []string
	fresh  func() S
	onLine func(s S, line []byte, at int64)
	// startAt is ScanOptions.startAt: where a new scan of a file this long
	// begins (a line start, or mid-line).
	startAt func(f *os.File, size int64) int64
	// keep is how a scan outlives this process (nil: it doesn't).
	keep *scanKeep[S]
}

// scanSlots are the reads in the background under way, across every file
// and kind of scan: each chunk takes one, so that many files are read side
// by side and the others wait for their next chunk. A start reads every
// open session at once; unbounded, that was a core and a buffer for each.
var scanSlots = make(chan struct{}, 4)

// scanBuffers are the buffers scans read into.
var scanBuffers = sync.Pool{New: func() any { return new([lineChunk]byte) }}

func newLineScans[S any](fresh func() S, onLine func(S, []byte, int64)) *lineScans[S] {
	return &lineScans[S]{m: map[string]*lineScan[S]{}, fresh: fresh, onLine: onLine}
}

func (c *lineScans[S]) set(file string, s *lineScan[S]) {
	if _, ok := c.m[file]; !ok {
		c.order = append(c.order, file)
	}
	c.m[file] = s
}

func (c *lineScans[S]) del(file string) {
	if _, ok := c.m[file]; !ok {
		return
	}
	delete(c.m, file)
	for i, f := range c.order {
		if f == file {
			c.order = append(c.order[:i:i], c.order[i+1:]...)
			break
		}
	}
}

// touch moves file to the back of order: trim lets go of the file used
// longest ago, not the one scanned first. Called with c.mu held.
func (c *lineScans[S]) touch(file string) {
	n := len(c.order)
	if n == 0 || c.order[n-1] == file {
		return
	}
	for i := n - 2; i >= 0; i-- {
		if c.order[i] == file {
			copy(c.order[i:], c.order[i+1:])
			c.order[n-1] = file
			return
		}
	}
}

// trim lets the file used longest ago go once there are more than limit.
// A limit below the files in use makes every scan read its file again
// (from the start, for the job index): keep it above them.
func (c *lineScans[S]) trim(limit int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.order) > limit {
		c.del(c.order[0])
	}
}

// scan is scanLines: it reads the file up to its end and calls use with the
// state, under that file's lock. False, and use is not called, while the
// file is first being read in the background or can't be read; a scan read
// whole once is used while a later stretch is read in the background.
func (c *lineScans[S]) scan(file string, use func(S)) bool {
	given := func(s *lineScan[S]) bool {
		if !s.ready {
			return false
		}
		if use != nil {
			use(s.state)
		}
		return true
	}
	c.mu.Lock()
	s := c.m[file]
	if s != nil {
		c.touch(file)
	}
	c.mu.Unlock()
	if s != nil {
		reading, ok := func() (bool, bool) {
			s.mu.Lock()
			defer s.mu.Unlock()
			if s.reading != nil {
				return true, given(s)
			}
			return false, false
		}()
		if reading {
			return ok
		}
	}
	f, err := os.Open(file)
	if err != nil {
		return false
	}
	defer f.Close()
	sz, err := size(f)
	if err != nil {
		if s == nil {
			return false
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		return given(s)
	}
	if s == nil {
		fresh := c.resume(f, file, sz)
		if fresh == nil {
			var from int64
			if c.startAt != nil {
				from = c.startAt(f, sz)
			}
			fresh = &lineScan[S]{offset: from, restAt: from, saved: from, midLine: from > 0, state: c.fresh()}
		}
		c.mu.Lock()
		if existing := c.m[file]; existing != nil {
			s = existing
		} else {
			s = fresh
			c.set(file, s)
		}
		c.mu.Unlock()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.reading != nil {
		return given(s)
	}
	// A file that shrank was written anew: read it from the start.
	if sz < s.offset {
		var from int64
		if c.startAt != nil {
			from = c.startAt(f, sz)
		}
		s.offset = from
		s.rest = nil
		s.restAt = from
		s.saved = from
		s.midLine = from > 0
		s.state = c.fresh()
		s.ready = false
	}
	if sz-s.offset > readAtOnce {
		c.readInBackground(file, s)
		return given(s)
	}
	var buf []byte
	if left := sz - s.offset; left > 64<<10 {
		b := scanBuffers.Get().(*[lineChunk]byte)
		defer scanBuffers.Put(b)
		buf = b[:]
	} else {
		buf = make([]byte, max(left, 0)) // what a chat adds between looks
	}
	for s.offset < sz {
		n, err := f.ReadAt(buf[:min(int64(len(buf)), sz-s.offset)], s.offset)
		if n > 0 {
			s.fold(buf[:n], c.onLine)
		}
		if err != nil && err != io.EOF {
			return given(s)
		}
		if n <= 0 {
			break
		}
	}
	s.ready = true
	c.keepScan(f, file, s, keepScanEvery, true)
	return given(s)
}

// settled is scanSettled: it returns once the file's background read (if
// any) is over.
func (c *lineScans[S]) settled(file string) {
	c.mu.Lock()
	s := c.m[file]
	c.mu.Unlock()
	if s == nil {
		return
	}
	s.mu.Lock()
	done := s.reading
	s.mu.Unlock()
	if done != nil {
		<-done
	}
}

func (c *lineScans[S]) foldLocked(file string, s *lineScan[S], chunk []byte, skipped *int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.fold(chunk, func(state S, line []byte, at int64) {
		defer func() {
			if r := recover(); r != nil {
				*skipped++
				if *skipped == 1 {
					if _, ok := r.(unsureT); ok {
						log.Printf("[herdrtranscript] background scan skipped unsure line in %s at %d", file, at)
					} else {
						log.Printf("[herdrtranscript] background scan panicked on %s at %d: %v\n%s", file, at, r, debug.Stack())
					}
				}
			}
		}()
		c.onLine(state, line, at)
	})
}

// readInBackground reads the rest of the file into s a chunk at a time,
// holding only s.mu (via defer) to fold each chunk in and recovering line
// panics so a bad line cannot leave the mutex held and self-deadlock the
// cleanup defer. Called with s.mu held and c.mu unheld.
func (c *lineScans[S]) readInBackground(file string, s *lineScan[S]) {
	done := make(chan struct{})
	s.reading = done
	go func() {
		skipped := 0
		defer func() {
			if r := recover(); r != nil {
				log.Printf("[herdrtranscript] background scan aborted for %s: %v\n%s", file, r, debug.Stack())
			} else if skipped > 1 {
				log.Printf("[herdrtranscript] background scan skipped %d lines in %s", skipped, file)
			}
			s.mu.Lock()
			s.reading = nil
			s.mu.Unlock()
			close(done)
		}()
		f, err := os.Open(file)
		if err != nil {
			return // the next read tries again from where this one stopped
		}
		defer f.Close()
		for {
			c.mu.Lock()
			current := c.m[file] == s
			c.mu.Unlock()
			if !current {
				return
			}
			s.mu.Lock()
			offset := s.offset
			s.mu.Unlock()
			sz, err := size(f)
			if err != nil {
				return
			}
			if sz < offset {
				// Written anew: the next read starts over.
				c.mu.Lock()
				if c.m[file] == s {
					c.del(file)
				}
				c.mu.Unlock()
				return
			}
			if offset >= sz {
				break
			}
			n, err := c.readChunk(f, file, s, offset, min(lineChunk, sz-offset), &skipped)
			c.keepScan(f, file, s, keepScanMidway, false)
			if err != nil && err != io.EOF {
				return
			}
			if n <= 0 {
				break
			}
		}
		s.mu.Lock()
		s.ready = true
		s.mu.Unlock()
		c.keepScan(f, file, s, keepScanEvery, false)
	}()
}

// readChunk reads n bytes at offset and folds them into s, in one of
// scanSlots.
func (c *lineScans[S]) readChunk(f *os.File, file string, s *lineScan[S], offset, n int64, skipped *int) (int, error) {
	scanSlots <- struct{}{}
	defer func() { <-scanSlots }()
	buf := scanBuffers.Get().(*[lineChunk]byte)
	defer scanBuffers.Put(buf)
	k, err := f.ReadAt(buf[:n], offset)
	if k > 0 {
		c.foldLocked(file, s, buf[:k], skipped)
	}
	return k, err
}

// fold hands the whole lines in chunk (read at the scan's offset) to onLine,
// and moves the offset past it.
func (s *lineScan[S]) fold(chunk []byte, onLine func(S, []byte, int64)) {
	base := s.offset
	s.offset += int64(len(chunk))
	start := 0
	var spare []byte // of a line pieced together, for the next one begun
	for {
		nl := bytes.IndexByte(chunk[start:], '\n')
		if nl < 0 {
			break
		}
		nl += start
		line, at := chunk[start:nl], base+int64(start)
		if len(s.rest) > 0 {
			line, at = append(s.rest, line...), s.restAt
			spare = line[:0]
		}
		s.rest = nil
		start = nl + 1
		if s.midLine {
			s.midLine = false
			continue
		}
		if len(line) > 0 {
			onLine(s.state, line, at)
		}
	}
	if start < len(chunk) {
		if len(s.rest) == 0 {
			s.rest, s.restAt = spare, base+int64(start)
		}
		// A copy: the chunk's buffer is read into again.
		s.rest = append(s.rest, chunk[start:]...)
	}
}
