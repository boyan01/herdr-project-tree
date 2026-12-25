// Command chat-helper reads a coding agent's session file for the chat view:
//
//	chat-helper <claude|codex|pi|agy> <file> [-limit N] [-before OFFSET]
//	chat-helper <format> <file> -since OFFSET [-size BYTES -wait 20s]
//
// With -wait it returns as soon as the file is no longer BYTES long, or
// {"unchanged":true} when the time is up. "reset" says the page replaces what
// the caller holds rather than adding to it. It only reads; pictures found in
// the session are written to the cache folder so the window can show them.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"time"

	ht "chat-helper/internal/herdrtranscript"
)

func fail(err error) {
	_ = json.NewEncoder(os.Stdout).Encode(map[string]any{"error": err.Error()})
	os.Exit(0)
}

func main() {
	if len(os.Args) < 3 {
		fmt.Fprintln(os.Stderr, "usage: chat-helper <format> <file> [flags]")
		os.Exit(2)
	}
	format, path := os.Args[1], os.Args[2]
	fs := flag.NewFlagSet("chat-helper", flag.ExitOnError)
	limit := fs.Int("limit", 60, "items a page has at least")
	before := fs.Int64("before", -1, "the page that ends here")
	since := fs.Int64("since", -1, "only what came after this")
	size := fs.Int64("size", -1, "with -wait: the length already seen")
	wait := fs.Duration("wait", 0, "wait this long for a change")
	_ = fs.Parse(os.Args[3:])

	length := func() int64 {
		st, err := os.Stat(path)
		if err != nil {
			fail(err)
		}
		return st.Size()
	}
	now := length()
	for end := time.Now().Add(*wait); *wait > 0 && now == *size; now = length() {
		if time.Now().After(end) {
			fmt.Println(`{"unchanged":true}`)
			return
		}
		time.Sleep(120 * time.Millisecond)
	}

	cache, err := os.UserCacheDir()
	if err != nil {
		fail(err)
	}
	images := filepath.Join(cache, "herdr-chat-view", "images")
	t := &ht.Transcript{Path: path, Format: format, Images: ht.NewImageStore(images)}
	if format == ht.Agy {
		if _, err := t.AgyIndexed(ht.AgyIndexEntry(path), nil); err != nil {
			fail(err)
		}
	}
	var page *ht.Page
	if *since >= 0 {
		if page, err = t.ReadSince(*since, 2000, 32<<20); err != nil {
			fail(err)
		}
	}
	reset := page == nil && *before < 0
	if page == nil {
		if page, err = t.ReadBefore(*before, *limit); err != nil {
			fail(err)
		}
	}
	if format == ht.Claude {
		if _, err := ht.SettleBackgroundSubagents(path, page.Items, time.Now()); err != nil {
			fail(err)
		}
	}
	out := map[string]any{"page": page.JS(), "reset": reset, "size": now, "images": images}
	if *before < 0 {
		queued, err := t.PendingQueue()
		if err != nil {
			fail(err)
		}
		todos, err := t.LatestTodos()
		if err != nil {
			fail(err)
		}
		settings, err := t.AgentSettings()
		if err != nil {
			fail(err)
		}
		out["queued"], out["todos"], out["settings"] = ht.QueueJS(queued), ht.TodosJS(todos), settings.JS(nil)
	}
	if err := json.NewEncoder(os.Stdout).Encode(out); err != nil {
		os.Exit(1)
	}
}
