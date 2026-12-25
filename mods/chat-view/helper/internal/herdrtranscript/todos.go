package herdrtranscript

import (
	"bytes"
	"math"
	"strings"

	"chat-helper/internal/jsonx"
)

const todosTail int64 = 8 * mb

// TodoItem is one task in the session's current todo list.
type TodoItem struct {
	Content    string
	Status     string // "pending" | "in_progress" | "completed"
	ActiveForm string
}

// TodosJS encodes todos in the JSON shape shared with clients.
func TodosJS(todos []TodoItem) []any {
	out := make([]any, len(todos))
	for i, td := range todos {
		o := obj("content", td.Content, "status", td.Status)
		if td.ActiveForm != "" {
			o.Set("activeForm", td.ActiveForm)
		}
		out[i] = o
	}
	return out
}

func normalizeTodoStatus(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "completed", "done":
		return "completed"
	case "in_progress", "in-progress":
		return "in_progress"
	default:
		return "pending"
	}
}

func todoStr(v any) string {
	s, _ := v.(string)
	return strings.TrimSpace(s)
}

func parseTodoArray(arr []any, primaryKey string) []TodoItem {
	out := make([]TodoItem, 0, len(arr))
	for _, raw := range arr {
		if !isObj(raw) {
			continue
		}
		content := todoStr(get(raw, primaryKey))
		if content == "" && primaryKey != "content" {
			content = todoStr(get(raw, "content"))
		}
		if content == "" && primaryKey != "step" {
			content = todoStr(get(raw, "step"))
		}
		if content == "" && primaryKey != "title" {
			content = todoStr(get(raw, "title"))
		}
		if content == "" {
			continue
		}
		out = append(out, TodoItem{
			Content:    content,
			Status:     normalizeTodoStatus(todoStr(get(raw, "status"))),
			ActiveForm: todoStr(get(raw, "activeForm")),
		})
	}
	return out
}

func parsePiPhases(phases []any) []TodoItem {
	var out []TodoItem
	for _, ph := range phases {
		tasks, ok := get(ph, "tasks").([]any)
		if !ok {
			continue
		}
		out = append(out, parseTodoArray(tasks, "content")...)
	}
	if out == nil {
		return []TodoItem{}
	}
	return out
}

func extractTodosFromToolInput(name string, input any, done bool) ([]TodoItem, bool) {
	switch name {
	case "TodoWrite", "todo_write", "todowrite":
		arr, ok := get(input, "todos").([]any)
		if !ok {
			return nil, false
		}
		out := parseTodoArray(arr, "content")
		if len(out) == 0 && !done {
			return nil, false
		}
		return out, true
	case "update_plan":
		arr, ok := get(input, "plan").([]any)
		if !ok {
			return nil, false
		}
		out := parseTodoArray(arr, "step")
		if len(out) == 0 && !done {
			return nil, false
		}
		return out, true
	case "update_steps":
		arr, ok := get(input, "steps").([]any)
		if !ok {
			return nil, false
		}
		out := parseTodoArray(arr, "title")
		if len(out) == 0 && !done {
			return nil, false
		}
		return out, true
	}
	return nil, false
}

// ExtractTodosFromItems returns the latest todo list found in parsed chat items.
// found is true only when a todo tool update was present (including an explicit clear).
func ExtractTodosFromItems(items []*Item) ([]TodoItem, bool) {
	for i := len(items) - 1; i >= 0; i-- {
		it := items[i]
		if it == nil || it.Kind != "tool" || it.Tool == nil || it.Tool.IsError() {
			continue
		}
		if todos, ok := extractTodosFromToolInput(it.Tool.Name(), it.Tool.Input(), it.Tool.Done()); ok {
			return todos, true
		}
	}
	return nil, false
}

// LatestTodos scans the tail of the transcript backwards for the most recent
// todo list across Claude Code, Codex, pi/omp, OpenCode, Grok, and Agy.
func (t *Transcript) LatestTodos() (todos []TodoItem, err error) {
	defer guard(&err)
	buf, base, err := t.tailAt(todosTail)
	if err != nil {
		return nil, err
	}
	switch t.format() {
	case Codex:
		return latestCodexTodos(buf), nil
	case Pi:
		return latestPiTodos(buf), nil
	case Agy:
		return t.latestAgyTodos(buf, base), nil
	default:
		return latestClaudeTodos(buf, t.Sidechain), nil
	}
}

func reverseLines(buf []byte, fn func(line []byte) bool) {
	end := len(buf)
	for end > 0 {
		nl := bytes.LastIndexByte(buf[:end], '\n')
		var line []byte
		if nl < 0 {
			line = buf[:end]
			end = 0
		} else {
			line = buf[nl+1 : end]
			end = nl
		}
		if len(line) == 0 {
			continue
		}
		if fn(line) {
			return
		}
	}
}

func hasTodoHint(line []byte) bool {
	return bytes.Contains(line, []byte("TodoWrite")) ||
		bytes.Contains(line, []byte("todo_write")) ||
		bytes.Contains(line, []byte("todowrite")) ||
		bytes.Contains(line, []byte("update_plan")) ||
		bytes.Contains(line, []byte("update_steps"))
}

func latestClaudeTodos(buf []byte, sidechain bool) []TodoItem {
	var found []TodoItem
	reverseLines(buf, func(line []byte) bool {
		if !hasTodoHint(line) {
			return false
		}
		e, ok := parseJSON(line)
		if !ok || !isObj(e) {
			return false
		}
		if !sidechain && get(e, "isSidechain") == true {
			return false
		}
		if get(e, "type") != "assistant" {
			return false
		}
		content, ok := get(get(e, "message"), "content").([]any)
		if !ok {
			return false
		}
		for i := len(content) - 1; i >= 0; i-- {
			b := content[i]
			if get(b, "type") != "tool_use" {
				continue
			}
			name, _ := get(b, "name").(string)
			if todos, ok := extractTodosFromToolInput(name, get(b, "input"), true); ok {
				found = todos
				return true
			}
		}
		return false
	})
	if found == nil {
		return []TodoItem{}
	}
	return found
}

func latestCodexTodos(buf []byte) []TodoItem {
	var found []TodoItem
	reverseLines(buf, func(line []byte) bool {
		if !hasTodoHint(line) {
			return false
		}
		e, ok := parseJSON(line)
		if !ok || !isObj(e) || get(e, "type") != "response_item" {
			return false
		}
		p := get(e, "payload")
		if get(p, "type") != "function_call" {
			return false
		}
		name, _ := get(p, "name").(string)
		rawArgs := get(p, "arguments")
		var args any = rawArgs
		if s, ok := rawArgs.(string); ok {
			if parsed, ok := parseJSONString(s); ok {
				args = parsed
			}
		}
		if todos, ok := extractTodosFromToolInput(name, args, true); ok {
			found = todos
			return true
		}
		return false
	})
	if found == nil {
		return []TodoItem{}
	}
	return found
}

func latestPiTodos(buf []byte) []TodoItem {
	var found []TodoItem
	reverseLines(buf, func(line []byte) bool {
		if !hasTodoHint(line) && !bytes.Contains(line, []byte(`"phases"`)) && !bytes.Contains(line, []byte(`"todo"`)) {
			return false
		}
		e, ok := parseJSON(line)
		if !ok || !isObj(e) || get(e, "type") != "message" {
			return false
		}
		msg := get(e, "message")
		role, _ := get(msg, "role").(string)
		if role == "toolResult" {
			if get(msg, "isError") == true {
				return false
			}
			toolName, _ := get(msg, "toolName").(string)
			if toolName == "todo" || toolName == "TodoWrite" {
				if phases, ok := get(get(msg, "details"), "phases").([]any); ok {
					found = parsePiPhases(phases)
					return true
				}
			}
			return false
		}
		if role != "assistant" {
			return false
		}
		content, ok := get(msg, "content").([]any)
		if !ok {
			return false
		}
		for i := len(content) - 1; i >= 0; i-- {
			b := content[i]
			if get(b, "type") != "toolCall" {
				continue
			}
			name, _ := get(b, "name").(string)
			args := get(b, "arguments")
			if todos, ok := extractTodosFromToolInput(name, args, true); ok {
				found = todos
				return true
			}
			if name == "todo" {
				// Only take explicit list/items (e.g. init before toolResult lands);
				// incremental ops like done/start lack the full list until toolResult.
				var out []TodoItem
				hasList := false
				if items, ok := get(args, "items").([]any); ok {
					hasList = true
					for _, x := range items {
						if s := todoStr(x); s != "" {
							out = append(out, TodoItem{Content: s, Status: "pending"})
						}
					}
				}
				if list, ok := get(args, "list").([]any); ok {
					hasList = true
					for _, ph := range list {
						if items, ok := get(ph, "items").([]any); ok {
							for _, x := range items {
								if s := todoStr(x); s != "" {
									out = append(out, TodoItem{Content: s, Status: "pending"})
								}
							}
						}
					}
				}
				if hasList {
					if out == nil {
						out = []TodoItem{}
					}
					found = out
					return true
				}
			}
		}
		return false
	})
	if found == nil {
		return []TodoItem{}
	}
	return found
}

func (t *Transcript) latestAgyTodos(buf []byte, base int64) []TodoItem {
	type line struct {
		at, end int
		step    float64
	}
	var steps []line
	pos := 0
	for pos < len(buf) {
		end := bytes.IndexByte(buf[pos:], '\n')
		if end < 0 {
			end = len(buf)
		} else {
			end += pos
		}
		steps = append(steps, line{pos, end, agyStepOf(buf[pos:end])})
		pos = end + 1
	}
	var cut func(int, float64) bool
	if base >= 0 {
		cut = t.agyCut(base)
	}
	floor := math.Inf(1)
	for i := len(steps) - 1; i >= 0; i-- {
		s := steps[i]
		kept := s.step >= 0 && s.step < floor && (cut == nil || !cut(s.at, s.step))
		if s.step >= 0 {
			floor = min(floor, s.step)
		}
		if !kept {
			continue
		}
		raw := buf[s.at:s.end]
		if !hasTodoHint(raw) {
			continue
		}
		e, ok := parseJSON(raw)
		if !ok || !isObj(e) {
			continue
		}
		if agyTruncated(e) {
			if full := agyFullStep(t.Path, e); full != nil {
				e = full
			}
		}
		if get(e, "type") != "PLANNER_RESPONSE" {
			continue
		}
		calls, _ := get(e, "tool_calls").([]any)
		for j := len(calls) - 1; j >= 0; j-- {
			c := calls[j]
			if !isObj(c) {
				continue
			}
			args := getU(c, "args")
			if args == nil || args == any(undef) {
				args = jsonx.NewObject()
			}
			name, input := AgyTool(nz(get(c, "name"), ""), args)
			if todos, ok := extractTodosFromToolInput(name, input, true); ok {
				return todos
			}
		}
	}
	return []TodoItem{}
}
