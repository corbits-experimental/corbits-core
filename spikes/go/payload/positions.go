// Package payload is the value positions of an event: which of its values
// are a run's content, how one leaves the event for a blob and comes back,
// and what an erasure took. An event here is its JSON value, since a
// position names a place in the JSON.
package payload

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"intx/event"
	"intx/jsonv"
)

// Event is an event, or an input before it is one, as a JSON value.
type Event = map[string]any

const failed = "/result/error/message"

var (
	message = []string{"/content", "/payload", "/attachments"}
	result  = []string{"/result/content", "/result/detail", "/result/pending/request"}
)

func under(prefix string, paths []string) []string {
	out := make([]string, len(paths))
	for i, p := range paths {
		out[i] = prefix + p
	}
	return out
}

// positions are the paths in its data each kernel kind's payloads are at.
var positions = map[string][]string{
	event.KindRunStarted:           {"/trigger/payload"},
	event.KindRunCompleted:         {"/output/ref"},
	event.KindRunFailed:            {"/error/message"},
	event.KindStepStarted:          {"/input/ref"},
	event.KindStepCompleted:        {"/output/ref"},
	event.KindStepFailed:           {"/error/message"},
	event.KindChildSpawned:         {"/input/ref"},
	event.KindChildCancelRequested: {"/input/data"},
	event.KindMessageSent:          under("/message", message),
	event.KindGateOpened:           {"/request", "/call/arguments"},
	event.KindTurnAppended:         {"/turn/content"},
	event.KindTurnCompacted:        {"/summary"},
	"intent.inference.complete":    {"/input/turns"},
	"intent.tools.run":             {"/input/call/arguments"},
	"intent.isolation.call":        {"/input/call/arguments"},
	"intent.access.decide":         {"/input/context"},
	"intent.messaging.send":        under("/input/message", message),
	"outcome.inference.complete":   {"/result/output/turn/content"},
	"outcome.tools.run":            under("/result/output", result),
	"outcome.isolation.call":       under("/result/output", result),
	"outcome.access.decide":        {"/result/output/request"},
	event.KindInputMessage:         under("/message", message),
	event.KindInputSignal:          {"/payload"},
	event.KindInputChildEnded:      {"/end/output/ref", "/end/error/message"},
	event.KindInputAnswer:          {"/answer/content"},
	event.KindInputRefused:         {"/message"},
}

// moduleSlot is where a module event of each class holds its data.
var moduleSlot = map[event.Class]string{
	event.ClassDecision: "/data",
	event.ClassIntent:   "/input",
	event.ClassOutcome:  "/result/output",
	event.ClassInput:    "/data",
}

// parentTrigger is the trigger of a run its parent spawned: what it names
// is the run's place in its tree, and only the input is content.
const parentTrigger = "parent"

// Paths are the positions of an event of kind with data.
func Paths(kind string, data any) []string {
	if kind == event.KindRunStarted && At(data, "/trigger/type") == parentTrigger {
		return []string{"/trigger/payload/input/ref"}
	}
	of := event.Classify(kind)
	paths := []string{}
	if of.Module != "" {
		paths = append(paths, moduleSlot[of.Class])
	}
	paths = append(paths, positions[kind]...)
	if of.Class == event.ClassOutcome {
		paths = append(paths, failed)
	}
	return paths
}

func pathsOf(e Event) []string { return Paths(kindOf(e), e["data"]) }

func kindOf(e Event) string {
	kind, _ := e["kind"].(string)
	return kind
}

func keys(path string) []string {
	parts := strings.Split(path, "/")[1:]
	for i, key := range parts {
		parts[i] = strings.ReplaceAll(strings.ReplaceAll(key, "~1", "/"), "~0", "~")
	}
	return parts
}

// At is the value at a path of data, nil where there is none.
func At(data any, path string) any {
	for _, key := range keys(path) {
		of, ok := data.(map[string]any)
		if !ok {
			return nil
		}
		data = of[key]
	}
	return data
}

// With is data with value at a path, data itself unchanged.
func With(data any, path string, value any) any { return with(data, keys(path), value) }

func with(data any, keys []string, value any) any {
	if len(keys) == 0 {
		return value
	}
	of, _ := data.(map[string]any)
	out := make(map[string]any, len(of)+1)
	for k, v := range of {
		out[k] = v
	}
	out[keys[0]] = with(out[keys[0]], keys[1:], value)
	return out
}

// spillable: a string, a list or an object, whose empty value of its own
// kind stands in for it.
func spillable(v any) bool {
	switch v.(type) {
	case string, []any, map[string]any:
		return true
	}
	return false
}

func emptyOf(v any) any {
	switch v.(type) {
	case string:
		return ""
	case []any:
		return []any{}
	}
	return map[string]any{}
}

func isEmpty(v any) bool {
	switch v := v.(type) {
	case string:
		return v == ""
	case []any:
		return len(v) == 0
	case map[string]any:
		return len(v) == 0
	}
	return false
}

// Entries are the blobs an event names.
func Entries(e Event) []event.BlobEntry {
	var entries []event.BlobEntry
	if listed, ok := e["blobs"]; ok {
		_ = jsonv.Into(listed, &entries)
	}
	return entries
}

// ValueEntries are the blobs that hold a value of the event, rather than
// bytes a value names.
func ValueEntries(e Event) []event.BlobEntry {
	return slices.DeleteFunc(Entries(e), func(b event.BlobEntry) bool { return b.MediaType != "" })
}

func withEntries(e Event, entries []event.BlobEntry) Event {
	if len(entries) == 0 {
		return e
	}
	listed, _ := jsonv.Of(entries)
	return withField(e, "blobs", listed)
}

func withField(e Event, key string, value any) Event {
	return with(e, []string{key}, value).(map[string]any)
}

// StoredForm says why an event is not in the form a store holds, or is
// empty: each blob it names is at a payload of it, named once, and a value
// in a blob is empty in the event.
func StoredForm(e Event) string {
	kind, paths := kindOf(e), pathsOf(e)
	seen := map[string]bool{}
	for _, entry := range Entries(e) {
		if !slices.Contains(paths, entry.Path) {
			return fmt.Sprintf("blobs names %s, which is not a payload of %s", entry.Path, kind)
		}
		key := entry.Path
		if entry.MediaType != "" {
			key += " " + entry.Blob
		}
		if seen[key] {
			return fmt.Sprintf("blobs names %s twice", entry.Path)
		}
		seen[key] = true
		if entry.MediaType == "" && !isEmpty(At(e["data"], entry.Path)) {
			return fmt.Sprintf("data%s must be empty, its value in the blob blobs names: append an event as stored",
				strings.ReplaceAll(entry.Path, "/", "."))
		}
	}
	return ""
}

// Padded is an event with text at a path of it, where a number names an
// item of a list.
func Padded(e Event, path, text string) Event {
	return padded(e, keys(path), text).(map[string]any)
}

func padded(v any, keys []string, text string) any {
	if len(keys) == 0 {
		return text
	}
	items, ok := v.([]any)
	if !ok {
		return with(v, keys[:1], padded(At(v, "/"+keys[0]), keys[1:], text))
	}
	i, _ := strconv.Atoi(keys[0])
	out := slices.Clone(items)
	out[i] = padded(items[i], keys[1:], text)
	return out
}
