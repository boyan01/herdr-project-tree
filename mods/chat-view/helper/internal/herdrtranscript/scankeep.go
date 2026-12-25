package herdrtranscript

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log"
	"os"
	"path/filepath"
	"sync/atomic"
	"time"
)

// Scans kept across restarts. What a lineScan learned of a transcript was
// only in memory, so each start of Alma read every open session again from
// far back: with sessions of 2 to 11 GB that was tens of GB, a minute of
// CPU after each update. A scan is a few fields and how far it read, so it
// is written down now and then and the next start goes on from there.
//
// A saved scan is only a shortcut: one that doesn't fit its transcript, or
// can't be read, is passed over and the transcript scanned as if there were
// none.

// scanRules is the version of what the scans gather. Raise it whenever the
// same lines would now give another state (a rule of foldClaudeLine,
// foldPiLine or indexJobLine, or a field of what they fill): a scan saved
// under other rules is not used. TestScanRulesVersion watches over it.
const scanRules = 1

const (
	// keepScanEvery: a scan is written down again once it read this much
	// more. A start then has at most this much to read per transcript,
	// which it does at once (readAtOnce).
	keepScanEvery = readAtOnce
	// keepScanMidway: the same within one long read in the background, so
	// a quit in the middle of a first read loses little of it.
	keepScanMidway = 256 << 20
	// scanMarkLen is how much of the transcript's start, and of what lies
	// before the offset, tells that it is still the file that was read.
	scanMarkLen = 4 << 10
	// keepScanFor: a scan not used for this long is let go.
	keepScanFor = 30 * 24 * time.Hour
)

// scansDir is where scans are kept, nil for nowhere.
var scansDir atomic.Pointer[string]

// KeepScansIn has the scans of transcripts kept in dir ("": kept nowhere),
// and lets go of those there that nothing used in a month.
func KeepScansIn(dir string) {
	if dir == "" {
		scansDir.Store(nil)
		return
	}
	scansDir.Store(&dir)
	go func() {
		entries, _ := os.ReadDir(dir)
		for _, e := range entries {
			if st, err := e.Info(); err == nil && st.Mode().IsRegular() && time.Since(st.ModTime()) > keepScanFor {
				os.Remove(filepath.Join(dir, e.Name()))
			}
		}
	}()
}

// scanKeep is how one kind of scan is kept: kind names it, save gives its
// state as something JSON holds, load takes that back.
type scanKeep[S any] struct {
	kind string
	save func(S) any
	load func(data []byte) (S, error)
}

// savedScan is a scan as written down.
type savedScan struct {
	Rules int `json:"rules"`
	// File is the transcript, for whoever looks in the folder.
	File string `json:"file"`
	// Offset is a line's start: everything before it is in State.
	Offset int64           `json:"offset"`
	Mark   string          `json:"mark"`
	State  json.RawMessage `json:"state"`
}

func savedScanPath(kind, file string) string {
	dir := scansDir.Load()
	if dir == nil {
		return ""
	}
	sum := sha256.Sum256([]byte(kind + "\x00" + file))
	return filepath.Join(*dir, kind+"-"+hex.EncodeToString(sum[:16])+".json")
}

// scanMark tells one transcript read up to offset from another: a hash of
// its first bytes and of the last ones before offset.
func scanMark(f *os.File, offset int64) (string, error) {
	h := sha256.New()
	n := min(offset, scanMarkLen)
	for _, at := range []int64{0, offset - n} {
		if _, err := io.Copy(h, io.NewSectionReader(f, at, n)); err != nil {
			return "", err
		}
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// resume is the scan of file kept from before, nil when there is none to
// go on from. A short transcript isn't looked up: it is read at once.
func (c *lineScans[S]) resume(f *os.File, file string, sz int64) *lineScan[S] {
	if c.keep == nil || sz <= keepScanEvery {
		return nil
	}
	p := savedScanPath(c.keep.kind, file)
	if p == "" {
		return nil
	}
	data, err := os.ReadFile(p)
	if err != nil {
		return nil
	}
	var saved savedScan
	if json.Unmarshal(data, &saved) != nil || saved.Rules != scanRules || saved.File != file || saved.Offset <= 0 || saved.Offset > sz {
		return nil
	}
	if mark, err := scanMark(f, saved.Offset); err != nil || mark != saved.Mark {
		return nil // written anew since
	}
	state, err := c.keep.load(saved.State)
	if err != nil {
		return nil
	}
	if st, err := os.Stat(p); err == nil && time.Since(st.ModTime()) > 24*time.Hour {
		now := time.Now()
		os.Chtimes(p, now, now) // still in use (KeepScansIn)
	}
	return &lineScan[S]{offset: saved.Offset, restAt: saved.Offset, saved: saved.Offset, state: state}
}

// keepScan writes s down when it read `every` more since it last was. Only
// the one reading s calls it, so writes of a scan never cross; locked says
// s.mu is held.
func (c *lineScans[S]) keepScan(f *os.File, file string, s *lineScan[S], every int64, locked bool) {
	if c.keep == nil {
		return
	}
	p := savedScanPath(c.keep.kind, file)
	if p == "" {
		return
	}
	saved, ok := func() (savedScan, bool) {
		if !locked {
			s.mu.Lock()
			defer s.mu.Unlock()
		}
		at := s.offset
		if len(s.rest) > 0 {
			at = s.restAt // the line begun is read again
		}
		if s.midLine || at-s.saved < every {
			return savedScan{}, false
		}
		s.saved = at // tried, whether or not it can be written
		state, err := json.Marshal(c.keep.save(s.state))
		return savedScan{Rules: scanRules, File: file, Offset: at, State: state}, err == nil
	}()
	if !ok {
		return
	}
	var err error
	if saved.Mark, err = scanMark(f, saved.Offset); err != nil {
		return
	}
	data, err := json.Marshal(saved)
	if err != nil {
		return
	}
	if err := writeScan(p, data); err != nil {
		log.Printf("[herdrtranscript] keeping a scan failed: %v", err)
	}
}

// writeScan puts data at p, whole or not at all. It holds what the user
// asked for (a goal, a loop's prompt), so only the user reads it.
func writeScan(p string, data []byte) error {
	dir := filepath.Dir(p)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".scan-*") // 0600
	if err != nil {
		return err
	}
	_, err = tmp.Write(data)
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(tmp.Name(), p)
	}
	if err != nil {
		os.Remove(tmp.Name())
	}
	return err
}

// loadAs reads a state saved as T back with into.
func loadAs[T, S any](into func(T) S) func([]byte) (S, error) {
	return func(data []byte) (S, error) {
		var v T
		if err := json.Unmarshal(data, &v); err != nil {
			var none S
			return none, err
		}
		return into(v), nil
	}
}

type savedCron struct {
	ID        string
	At        float64
	Recurring bool    `json:",omitempty"`
	Cron      *string `json:",omitempty"`
	Prompt    *string `json:",omitempty"`
}

type savedCall struct {
	Name   string
	At     float64
	JobID  string  `json:",omitempty"`
	Cron   *string `json:",omitempty"`
	Prompt *string `json:",omitempty"`
}

// savedClaude is a claudeState as written down: all of it but its clock.
type savedClaude struct {
	Goal       *string
	GoalAt     float64
	GoalSince  *float64
	GoalChecks []GoalCheck
	GoalCount  float64
	GoalEnded  *OngoingGoal
	PromptAt   float64

	WakeupDue    *float64
	WakeupCall   *string
	WakeupPrompt string
	WakeupEvery  *float64
	WakeupRuns   float64
	WakeupSince  *float64
	WakeupLast   *float64

	Crons   []savedCron // in cronOrder
	Pending map[string]savedCall
}

func keepClaude(now func() float64) *scanKeep[*claudeState] {
	return &scanKeep[*claudeState]{
		kind: "claude",
		save: func(s *claudeState) any {
			v := savedClaude{
				Goal: s.goal, GoalAt: s.goalAt, GoalSince: s.goalSince, GoalChecks: s.goalChecks, GoalCount: s.goalCount, GoalEnded: s.goalEnded, PromptAt: s.promptAt,
				WakeupDue: s.wakeupDue, WakeupCall: s.wakeupCall, WakeupPrompt: s.wakeupPrompt, WakeupEvery: s.wakeupEvery, WakeupRuns: s.wakeupRuns, WakeupSince: s.wakeupSince, WakeupLast: s.wakeupLast,
				Pending: map[string]savedCall{},
			}
			for _, id := range s.cronOrder {
				j := s.crons[id]
				v.Crons = append(v.Crons, savedCron{ID: id, At: j.at, Recurring: j.recurring, Cron: j.cron, Prompt: j.prompt})
			}
			for id, p := range s.pending {
				v.Pending[id] = savedCall{Name: p.name, At: p.at, JobID: p.jobID, Cron: p.cron, Prompt: p.prompt}
			}
			return v
		},
		load: loadAs(func(v savedClaude) *claudeState {
			s := &claudeState{
				now:  now,
				goal: v.Goal, goalAt: v.GoalAt, goalSince: v.GoalSince, goalChecks: v.GoalChecks, goalCount: v.GoalCount, goalEnded: v.GoalEnded, promptAt: v.PromptAt,
				wakeupDue: v.WakeupDue, wakeupCall: v.WakeupCall, wakeupPrompt: v.WakeupPrompt, wakeupEvery: v.WakeupEvery, wakeupRuns: v.WakeupRuns, wakeupSince: v.WakeupSince, wakeupLast: v.WakeupLast,
				crons: map[string]cronJob{}, pending: map[string]pendingCall{},
			}
			for _, j := range v.Crons {
				s.setCron(j.ID, cronJob{at: j.At, recurring: j.Recurring, cron: j.Cron, prompt: j.Prompt})
			}
			for id, p := range v.Pending {
				s.pending[id] = pendingCall{name: p.Name, at: p.At, jobID: p.JobID, cron: p.Cron, prompt: p.Prompt}
			}
			return s
		}),
	}
}

// savedPi is a piState as written down: all of it but its clock.
type savedPi struct {
	Mode *string
	Goal *OngoingGoal
}

func keepPi(now func() float64) *scanKeep[*piState] {
	return &scanKeep[*piState]{
		kind: "pi",
		save: func(s *piState) any { return savedPi{Mode: s.mode, Goal: s.goal} },
		load: loadAs(func(v savedPi) *piState { return &piState{now: now, mode: v.Mode, goal: v.Goal} }),
	}
}

type savedJob struct {
	At     int64
	Use    string
	CallAt int64
}

// savedJobs is a jobIndex as written down.
type savedJobs struct {
	Calls map[string]int64
	Jobs  map[string][]savedJob
}

var keepJobs = &scanKeep[*jobIndex]{
	kind: "jobs",
	save: func(s *jobIndex) any {
		v := savedJobs{Calls: s.calls, Jobs: make(map[string][]savedJob, len(s.jobs))}
		for id, entries := range s.jobs {
			for _, e := range entries {
				v.Jobs[id] = append(v.Jobs[id], savedJob{At: e.at, Use: e.use, CallAt: e.callAt})
			}
		}
		return v
	},
	load: loadAs(func(v savedJobs) *jobIndex {
		s := freshJobIndex()
		for id, at := range v.Calls {
			s.calls[id] = at
		}
		for id, entries := range v.Jobs {
			for _, e := range entries {
				s.jobs[id] = append(s.jobs[id], jobEntry{at: e.At, use: e.Use, callAt: e.CallAt})
			}
		}
		return s
	}),
}
