package herdrtranscript

import (
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"
)

// psEachPid stands in for one `ps <head...> -p a,b,c` on macOS: what that
// prints, from one `ps <head...> -p <pid>` per pid, each kept while the
// process lives (the same pid and start time, for psKeep) and asked again
// only for a pid it has not seen.
//
// macOS 26's ps spends one to three seconds of kernel time on a -p list
// of more than one pid (a single pid takes 3 ms), and the Codex, agy and
// Claude scans ran one every few seconds: half a core, all the time, on
// a Mac with agents in herdr. What ps prints of a process (its start,
// environment and arguments) stays while it runs, but for a process that
// sets its title: psKeep bounds that.
//
// The lines come in the order ps gives them: by terminal device, then pid.
// ok is false when args aren't `... -p <list>` with more than one pid;
// the caller then runs ps itself.
func psEachPid(args []string, one func(args []string) string) (out string, ok bool) {
	n := len(args)
	if n < 2 || args[n-2] != "-p" || !strings.Contains(args[n-1], ",") {
		return "", false
	}
	head := args[:n-2]
	for _, a := range head {
		if a == "-p" {
			return "", false
		}
	}
	type proc struct {
		pid   int
		tdev  int32
		start unix.Timeval
	}
	var procs []proc
	seen := map[int]bool{}
	for _, f := range strings.Split(args[n-1], ",") {
		pid, err := strconv.Atoi(f)
		if err != nil || pid <= 0 || pid > 99999 {
			return "", false // ps' own complaint (99999 is PID_MAX), not ours to copy
		}
		if seen[pid] {
			continue
		}
		seen[pid] = true
		k, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
		if err != nil || int(k.Proc.P_pid) != pid {
			continue // gone: ps prints nothing for it
		}
		procs = append(procs, proc{pid, k.Eproc.Tdev, k.Proc.P_starttime})
	}
	sort.Slice(procs, func(i, j int) bool {
		if procs[i].tdev != procs[j].tdev {
			return procs[i].tdev < procs[j].tdev
		}
		return procs[i].pid < procs[j].pid
	})
	key := strings.Join(head, "\x00")
	now := time.Now()
	psCache.mu.Lock()
	had := psCache.m[key]
	psCache.mu.Unlock()
	kept := make(map[int]psEntry, len(procs))
	var b strings.Builder
	for _, p := range procs {
		e, hit := had[p.pid]
		if !hit || e.start != p.start || now.Sub(e.at) >= psKeep {
			text := one(append(append([]string(nil), head...), "-p", strconv.Itoa(p.pid)))
			e = psEntry{start: p.start, out: text, at: now}
			if strings.TrimSpace(text) == "" {
				// Gone meanwhile, or ps failed: nothing printed, nothing kept.
				continue
			}
		}
		kept[p.pid] = e
		b.WriteString(e.out)
	}
	psCache.mu.Lock()
	if psCache.m == nil {
		psCache.m = map[string]map[int]psEntry{}
	}
	psCache.m[key] = kept
	psCache.mu.Unlock()
	return b.String(), true
}

type psEntry struct {
	start unix.Timeval
	out   string
	at    time.Time
}

// psKeep is how long a process's ps line is kept: one that rewrites its
// arguments (a process title) shows the new ones within it.
const psKeep = 5 * time.Minute

// psCache is psEachPid's: by ps' arguments before -p, each pid's output.
var psCache struct {
	mu sync.Mutex
	m  map[string]map[int]psEntry
}
