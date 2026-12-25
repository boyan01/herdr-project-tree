package herdrtranscript

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf16"

	"chat-helper/internal/jsonx"
)

// piStr is `typeof v === 'string' && v ? v : undefined`.
func piStr(v any) (string, bool) {
	s, ok := v.(string)
	return s, ok && s != ""
}

// piOr is the first of vs that piStr takes, else undefined.
func piOr(vs ...any) any {
	for _, v := range vs {
		if s, ok := piStr(v); ok {
			return s
		}
	}
	return undef
}

// jsQuote is JSON.stringify(s).
func jsQuote(s string) string {
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	_ = e.Encode(s)
	return strings.NewReplacer(` `, " ", ` `, " ").Replace(strings.TrimSuffix(b.String(), "\n"))
}

// FindPiSubagent is findPiSubagent: the transcript of the subagent
// pi-subagents ran for tool call toolCallID in the pi session sessionFile.
// Each subagent is a pi session of its own, whose header names the parent
// session; the parent records it as a `subagents:record` entry (id, status,
// sessionFile), and the Agent call's result carries the agent's id in its
// details. A run with no record yet (a foreground one still at work) is
// found by its header and its prompt.
func FindPiSubagent(sessionFile, toolCallID string) (sub *Subagent, err error) {
	defer guard(&err)
	if toolCallID == "" || len(utf16.Encode([]rune(toolCallID))) > 200 {
		return nil, nil
	}
	b, err := os.ReadFile(sessionFile)
	if err != nil {
		return nil, nil
	}
	quoted := jsQuote(toolCallID)
	var sessionID, agentID string
	var args, record any
	answered, background := false, false
	records := map[string]any{}
	for i, line := range strings.Split(jsonx.DecodeUTF8(b), "\n") {
		if i > 0 && !strings.Contains(line, quoted) && !strings.Contains(line, `"subagents:record"`) {
			continue
		}
		e, ok := parseJSONString(line)
		if !ok {
			continue
		}
		if i == 0 {
			if is(e, "type", "session") {
				sessionID, _ = piStr(get(e, "id"))
			}
			continue
		}
		if is(e, "type", "custom") && is(e, "customType", "subagents:record") {
			if id, ok := get(get(e, "data"), "id").(string); ok {
				records[id] = get(e, "data")
			}
			continue
		}
		m := get(e, "message")
		if is(m, "role", "assistant") {
			if blocks, ok := isArr(get(m, "content")); ok {
				for _, c := range blocks {
					if is(c, "type", "toolCall") && is(c, "id", toolCallID) && isObj(get(c, "arguments")) {
						args = get(c, "arguments")
					}
				}
			}
		} else if is(m, "role", "toolResult") && is(m, "toolCallId", toolCallID) {
			answered = true
			if id, ok := piStr(get(get(m, "details"), "agentId")); ok {
				agentID = id
			}
			background = is(get(m, "details"), "status", "background")
		}
	}
	if args == nil && !answered {
		return nil, nil
	}
	id := agentID
	if id == "" {
		id, _ = piStr(get(args, "resume"))
	}
	if id != "" {
		record = records[id]
	}
	file, _ := piStr(get(record, "sessionFile"))
	if file != "" {
		if _, err := os.Stat(file); err != nil {
			file = ""
		}
	}
	if file == "" {
		prompt, _ := piStr(get(args, "prompt"))
		file = piChildSession(sessionFile, sessionID, prompt)
	}
	if file == "" {
		return nil, nil
	}
	finished := answered && !background
	if record != nil {
		finished = !is(record, "status", "queued") && !is(record, "status", "running")
	}
	return &Subagent{File: file, AgentType: piOr(get(record, "type"), get(args, "subagent_type")),
		Description: piOr(get(record, "description"), get(args, "description")), Finished: finished}, nil
}

// piChildSession is the newest pi session, beside sessionFile or in its
// per-parent folder, that sessionFile started with prompt; "" for none.
func piChildSession(sessionFile, sessionID, prompt string) string {
	p := []rune(strings.TrimSpace(prompt))
	if len(p) == 0 {
		return ""
	}
	if len(p) > 200 {
		p = p[:200]
	}
	want := jsQuote(string(p))
	want = want[1 : len(want)-1]
	abs := func(f string) string { a, _ := filepath.Abs(f); return a }
	parent := abs(sessionFile)
	dirs := []string{filepath.Dir(sessionFile)}
	if sessionID != "" {
		dirs = append([]string{filepath.Join(filepath.Dir(sessionFile), sessionID)}, dirs...)
	}
	best, bestAt, found := "", int64(0), false
	for _, dir := range dirs {
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, ent := range entries {
			name := ent.Name()
			if !strings.HasSuffix(name, ".jsonl") {
				continue
			}
			file := filepath.Join(dir, name)
			if abs(file) == parent {
				continue
			}
			line, _, _ := strings.Cut(readFileHead(file, 4096), "\n")
			h, ok := parseJSONString(line)
			if !ok {
				continue
			}
			ps, isStr := get(h, "parentSession").(string)
			if !is(h, "type", "session") || !isStr || abs(ps) != parent {
				continue
			}
			if !strings.Contains(readFileHead(file, 256<<10), want) {
				continue
			}
			st, err := os.Stat(file)
			if err != nil {
				continue
			}
			if at := st.ModTime().UnixNano(); !found || at > bestAt {
				best, bestAt, found = file, at, true
			}
		}
	}
	return best
}

// readFileHead is up to max bytes from the start of file, as text; "" when
// it can't be read.
func readFileHead(file string, max int) string {
	f, err := os.Open(file)
	if err != nil {
		return ""
	}
	defer f.Close()
	buf := make([]byte, max)
	n, _ := f.Read(buf)
	return string(buf[:n])
}
