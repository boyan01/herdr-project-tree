package herdrtranscript

import (
	"math"

	"chat-helper/internal/jsonx"
)

// ParsePiLive is parsePiLive: the message pi is writing (pi-live.ts) as
// items marked streaming, with the ids the finished message will have;
// none for a message without a safe-integer timestamp, or one whose time
// toISOString can't write (where Node throws, a tick the stream skips).
func (t *Transcript) ParsePiLive(message *jsonx.Object) []*Item {
	ts, ok := message.Val("timestamp").(float64)
	if !ok || ts != math.Trunc(ts) || math.Abs(ts) > 1<<53-1 {
		return nil
	}
	iso, err := jsISOString(ts)
	if err != nil {
		return nil
	}
	line := jsonx.NewObject()
	line.Set("type", "message")
	line.Set("id", "")
	line.Set("timestamp", iso)
	line.Set("message", message)
	items := t.parsePi(memSpan([]byte(jsonx.MarshalString(line))), nil)
	for _, it := range items {
		it.Streaming = true
	}
	return items
}
