package payload

import (
	"context"
	"fmt"
	"regexp"
	"strings"

	"intx/event"
	"intx/jsonv"
	"intx/port"
)

var blobName = regexp.MustCompile(`^sha256-[0-9a-f]{64}$`)

// descriptors are the blob descriptors anywhere in v.
func descriptors(v any, found []port.BlobDescriptor) []port.BlobDescriptor {
	switch v := v.(type) {
	case []any:
		for _, item := range v {
			found = descriptors(item, found)
		}
	case map[string]any:
		var d port.BlobDescriptor
		blob, isBlob := v["blob"].(string)
		_, isMedia := v["mediaType"].(string)
		if isBlob && isMedia && blobName.MatchString(blob) && jsonv.Into(v, &d) == nil && v["size"] != nil {
			found = append(found, d)
		}
		for _, key := range jsonv.Keys(v) {
			found = descriptors(v[key], found)
		}
	}
	return found
}

// bytesEntries are the bytes an event's payloads name, each position's once.
func bytesEntries(e Event) []event.BlobEntry {
	var entries []event.BlobEntry
	seen := map[string]bool{}
	for _, path := range pathsOf(e) {
		value := At(e["data"], path)
		// A json: ref is its value, spelled in a string.
		if text, ok := value.(string); ok {
			ref, isJSON := strings.CutPrefix(text, "json:")
			if !isJSON {
				continue
			}
			value, _ = jsonv.Decode([]byte(ref))
		}
		for _, d := range descriptors(value, nil) {
			if key := path + " " + d.Blob; !seen[key] {
				seen[key] = true
				entries = append(entries, event.BlobEntry{Path: path, Blob: d.Blob, Size: d.Size, MediaType: d.MediaType})
			}
		}
	}
	return entries
}

// Listing is the event naming, in blobs, every byte its payloads name.
func Listing(e Event) Event {
	entries := Entries(e)
	has := map[string]bool{}
	for _, entry := range entries {
		has[entry.Path+" "+entry.Blob] = true
	}
	listed := len(entries)
	for _, entry := range bytesEntries(e) {
		if !has[entry.Path+" "+entry.Blob] {
			entries = append(entries, entry)
		}
	}
	if len(entries) == listed {
		return e
	}
	return withEntries(e, entries)
}

// Unheld says which bytes an event names that its run does not hold, or
// holds at another size; empty when it holds them all.
func Unheld(ctx context.Context, blobs port.Blobs, runID string, e Event) (string, error) {
	named := bytesEntries(e)
	for _, entry := range Entries(e) {
		if entry.MediaType != "" {
			named = append(named, entry)
		}
	}
	if len(named) == 0 {
		return "", nil
	}
	sizes := make([]*int64, len(named))
	if blobs != nil {
		ids := make([]string, len(named))
		for i, entry := range named {
			ids[i] = entry.Blob
		}
		held, err := blobs.Stat(ctx, port.StatBlobsRequest{RunID: runID, IDs: ids})
		if err != nil {
			return "", err
		}
		sizes = held
	}
	for i, entry := range named {
		if sizes[i] == nil || *sizes[i] != entry.Size {
			return fmt.Sprintf("the event names blob %s of %d bytes at %s, which the run does not hold at that size: put the bytes into the run first",
				entry.Blob, entry.Size, entry.Path), nil
		}
	}
	return "", nil
}

// HandOff copies the bytes an event names from one run to another, which
// names its copies by names of its own, and answers the event naming them.
func HandOff(ctx context.Context, blobs port.Blobs, from, to string, e Event) (Event, error) {
	entries := bytesEntries(e)
	if blobs == nil || len(entries) == 0 {
		return e, nil
	}
	ids := make([]string, len(entries))
	for i, entry := range entries {
		ids[i] = entry.Blob
	}
	names, err := Copy(ctx, blobs, from, to, ids)
	if err != nil {
		return nil, err
	}
	return Renamed(e, names), nil
}

// Copy puts blobs of one run into another and answers each one's new name.
func Copy(ctx context.Context, blobs port.Blobs, from, to string, ids []string) (map[string]string, error) {
	names := map[string]string{}
	for _, id := range ids {
		if _, done := names[id]; done {
			continue
		}
		held, err := blobs.Get(ctx, port.GetBlobRequest{RunID: from, Blob: id})
		if err != nil {
			return nil, err
		}
		if held == nil {
			continue
		}
		put, err := blobs.Put(ctx, port.PutBlobRequest{RunID: to, Size: &held.Size, Bytes: held.Bytes})
		if err != nil {
			return nil, err
		}
		names[id] = put.Blob
	}
	return names, nil
}

// Renamed is the event with each blob name replaced by its new one,
// wherever it is written.
func Renamed(e Event, names map[string]string) Event {
	if len(names) == 0 {
		return e
	}
	pairs := make([]string, 0, 2*len(names))
	for from, to := range names {
		pairs = append(pairs, from, to)
	}
	out, _ := jsonv.Decode([]byte(strings.NewReplacer(pairs...).Replace(string(jsonv.Canonical(e)))))
	return out.(map[string]any)
}
