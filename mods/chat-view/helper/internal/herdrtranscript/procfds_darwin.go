package herdrtranscript

import (
	"bytes"
	"encoding/binary"
	"math"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"unsafe"

	"github.com/ebitengine/purego"
)

// LsofOpenFiles stands in for `lsof -a -p a,b,c -d 0-999 -Fpn` (the agy
// and Codex scans) and `lsof -nP -Fpn -p a,b,c` (the held Pi session's)
// on macOS: each process's numbered descriptors that are files, as lsof
// prints them (p<pid>, then f<fd> and n<path> for each), read from libproc
// as lsof itself reads them. Sockets, pipes and the like are left out:
// lsof names them ("->0x…", "localhost:…", "count=…"), never a path a scan
// looks for; so are the second form's cwd and txt lines, which lsof puts
// before the numbered ones (a folder, the program and its libraries).
//
// lsof took 80 ms of CPU for a dozen agy processes, and the agy and Codex
// scans ran it every four and five seconds. ok is false for any other
// arguments, or when libproc can't be had; the caller then runs lsof.
func LsofOpenFiles(args []string) (string, bool) {
	var list string
	maxFd := int32(999)
	switch {
	case len(args) == 6 && args[0] == "-a" && args[1] == "-p" && args[3] == "-d" && args[4] == "0-999" && args[5] == "-Fpn":
		list = args[2]
	case len(args) == 4 && args[0] == "-nP" && args[1] == "-Fpn" && args[2] == "-p":
		list, maxFd = args[3], math.MaxInt32
	default:
		return "", false
	}
	var pids []int
	seen := map[int]bool{}
	for _, f := range strings.Split(list, ",") {
		pid, err := strconv.Atoi(f)
		if err != nil || pid <= 0 {
			return "", false // lsof's own complaint, not ours to copy
		}
		if !seen[pid] {
			seen[pid] = true
			pids = append(pids, pid)
		}
	}
	libprocOnce.Do(func() {
		a, err1 := purego.Dlsym(purego.RTLD_DEFAULT, "proc_pidinfo")
		b, err2 := purego.Dlsym(purego.RTLD_DEFAULT, "proc_pidfdinfo")
		if err1 == nil && err2 == nil && a != 0 && b != 0 {
			procPidinfoFn, procPidfdinfoFn = a, b
		}
	})
	if procPidinfoFn == 0 {
		return "", false
	}
	sort.Ints(pids) // lsof lists processes by pid
	var b []byte
	info := make([]byte, vnodeFdInfoWithPathSize)
	for _, pid := range pids {
		fds := pidFds(pid)
		head := false
		for _, fd := range fds {
			if fd.typ != proxFdtypeVnode || fd.fd < 0 || fd.fd > maxFd {
				continue
			}
			n := procPidfdinfo(int32(pid), fd.fd, procPidfdVnodePathInfo, info)
			if n != int32(len(info)) {
				continue // closed meanwhile
			}
			p := info[vnodePathOffset:]
			if i := bytes.IndexByte(p, 0); i >= 0 {
				p = p[:i]
			}
			if len(p) == 0 {
				continue
			}
			if !head {
				b = append(strconv.AppendInt(append(b, 'p'), int64(pid), 10), '\n')
				head = true
			}
			b = append(strconv.AppendInt(append(b, 'f'), int64(fd.fd), 10), '\n', 'n')
			b = append(append(b, p...), '\n')
		}
	}
	return string(b), true
}

type procFd struct {
	fd  int32
	typ uint32
}

// pidFds is a process's descriptors (proc_pidinfo PROC_PIDLISTFDS), none
// when it is gone or not the user's.
func pidFds(pid int) []procFd {
	size := procPidinfo(int32(pid), procPidListFds, 0, nil)
	for range 4 {
		if size <= 0 {
			return nil
		}
		size += 32 * procFdInfoSize // room for ones opened meanwhile
		buf := make([]byte, size)
		n := procPidinfo(int32(pid), procPidListFds, 0, buf)
		if n <= 0 {
			return nil
		}
		if n < size {
			out := make([]procFd, 0, n/procFdInfoSize)
			for at := int32(0); at+procFdInfoSize <= n; at += procFdInfoSize {
				out = append(out, procFd{int32(binary.LittleEndian.Uint32(buf[at:])), binary.LittleEndian.Uint32(buf[at+4:])})
			}
			return out
		}
		size = n * 2 // full: it may have more
	}
	return nil
}

// From <sys/proc_info.h>.
const (
	procPidListFds          = 1    // PROC_PIDLISTFDS
	procPidfdVnodePathInfo  = 2    // PROC_PIDFDVNODEPATHINFO
	proxFdtypeVnode         = 1    // PROX_FDTYPE_VNODE
	procFdInfoSize          = 8    // struct proc_fdinfo
	vnodeFdInfoWithPathSize = 1200 // struct vnode_fdinfowithpath
	// vip_path: after proc_fileinfo (24) and vnode_info (vinfo_stat 136,
	// vi_type, vi_pad, vi_fsid: 152).
	vnodePathOffset = 24 + 152
)

var (
	libprocOnce                    sync.Once
	procPidinfoFn, procPidfdinfoFn uintptr
)

// procPidinfo and procPidfdinfo are libproc's, called directly: through
// RegisterLibFunc each call cost six allocations, a look a few thousand.
func procPidinfo(pid, flavor int32, arg uint64, buf []byte) int32 {
	r, _, _ := purego.SyscallN(procPidinfoFn, uintptr(pid), uintptr(flavor), uintptr(arg), bufPtr(buf), uintptr(len(buf)))
	runtime.KeepAlive(buf)
	return int32(r)
}

func procPidfdinfo(pid, fd, flavor int32, buf []byte) int32 {
	r, _, _ := purego.SyscallN(procPidfdinfoFn, uintptr(pid), uintptr(fd), uintptr(flavor), bufPtr(buf), uintptr(len(buf)))
	runtime.KeepAlive(buf)
	return int32(r)
}

func bufPtr(b []byte) uintptr {
	if len(b) == 0 {
		return 0
	}
	return uintptr(unsafe.Pointer(&b[0]))
}
