//go:build darwin

package herdrtranscript

import (
	"encoding/binary"
	"os"
	"runtime"
	"sort"
	"sync"
	"unsafe"

	"github.com/ebitengine/purego"
	"golang.org/x/sys/unix"
)

// statRollouts reads a folder's rollouts with getattrlistbulk: names,
// times and sizes a few hundred at a time, where a stat each cost the
// finder's walk of ~/.codex/sessions (18k rollouts on HQ) 60 ms of system
// time every time its list ran out. ok=false when the call is not there
// or fails; the caller then lists and stats as before.
func statRollouts(dir string) ([]dirStat, bool) {
	bulkOnce.Do(func() {
		defer func() { recover() }() // purego panics on a missing symbol
		purego.RegisterLibFunc(&getattrlistbulk, purego.RTLD_DEFAULT, "getattrlistbulk")
	})
	if getattrlistbulk == nil {
		return nil, false
	}
	fd, err := unix.Open(dir, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, false
	}
	defer unix.Close(fd)
	attrs := unix.Attrlist{
		Bitmapcount: unix.ATTR_BIT_MAP_COUNT,
		Commonattr:  unix.ATTR_CMN_RETURNED_ATTRS | unix.ATTR_CMN_NAME | unix.ATTR_CMN_OBJTYPE | unix.ATTR_CMN_MODTIME,
		Fileattr:    unix.ATTR_FILE_DATALENGTH,
	}
	bp := bulkBufs.Get().(*[]byte)
	defer bulkBufs.Put(bp)
	buf := *bp
	var out []dirStat
	for {
		n := getattrlistbulk(int32(fd), &attrs, unsafe.Pointer(&buf[0]), uintptr(len(buf)), 0)
		runtime.KeepAlive(buf)
		if n < 0 {
			return nil, false
		}
		if n == 0 {
			break
		}
		at := 0
		for i := int32(0); i < n; i++ {
			e, size, ok := bulkEntry(dir, buf[at:])
			if !ok {
				return nil, false
			}
			if e.name != "" {
				out = append(out, e)
			}
			at += size
		}
	}
	// In os.ReadDir's order.
	sort.Slice(out, func(i, j int) bool { return out[i].name < out[j].name })
	return out, true
}

var (
	bulkOnce        sync.Once
	getattrlistbulk func(fd int32, attrs *unix.Attrlist, buf unsafe.Pointer, size uintptr, options uint64) int32
	bulkBufs        = sync.Pool{New: func() any { b := make([]byte, 32*1024); return &b }}
)

const vreg = 1 // VREG, a regular file

// bulkEntry is the rollout one packed entry names (name "" for any other
// name), and the entry's length. An entry holds its length, the
// attributes returned (attribute_set_t), and those in bit order: name
// (attrreference_t), type, modification time (timespec), and a file's
// data length. A rollout that is not a regular file, or whose time or
// size did not come back, is stat'ed, as os.Stat follows a link.
func bulkEntry(dir string, b []byte) (dirStat, int, bool) {
	le := binary.LittleEndian
	if len(b) < 24 {
		return dirStat{}, 0, false
	}
	size := int(le.Uint32(b))
	if size < 24 || size > len(b) {
		return dirStat{}, 0, false
	}
	b = b[:size]
	common, file := le.Uint32(b[4:]), le.Uint32(b[16:])
	if common&unix.ATTR_CMN_NAME == 0 {
		return dirStat{}, 0, false
	}
	at := 24
	field := func(n int) []byte {
		if at+n > size {
			return nil
		}
		at += n
		return b[at-n : at]
	}
	ref := field(8)
	if ref == nil {
		return dirStat{}, 0, false
	}
	off := 24 + int(int32(le.Uint32(ref)))
	nameLen := int(le.Uint32(ref[4:]))
	if off < 24 || nameLen < 1 || off+nameLen > size {
		return dirStat{}, 0, false
	}
	name := string(b[off : off+nameLen-1]) // without its NUL
	if !isRolloutName(name) {
		return dirStat{}, size, true
	}
	var typ, mtime, length []byte
	if common&unix.ATTR_CMN_OBJTYPE != 0 {
		typ = field(4)
	}
	if common&unix.ATTR_CMN_MODTIME != 0 {
		mtime = field(16)
	}
	if file&unix.ATTR_FILE_DATALENGTH != 0 {
		length = field(8)
	}
	if typ == nil || le.Uint32(typ) != vreg || mtime == nil || length == nil {
		st, err := os.Stat(dir + "/" + name)
		if err != nil {
			return dirStat{name: name}, size, true
		}
		return dirStat{name: name, st: RolloutStat{MtimeMs: mtimeMs(st), Size: st.Size()}, ok: true}, size, true
	}
	sec, nsec := int64(le.Uint64(mtime)), int64(le.Uint64(mtime[8:]))
	return dirStat{
		name: name,
		st:   RolloutStat{MtimeMs: float64(sec)*1e3 + float64(nsec)/1e6, Size: int64(le.Uint64(length))},
		ok:   true,
	}, size, true
}
