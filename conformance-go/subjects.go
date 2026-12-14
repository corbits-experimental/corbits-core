package main

// Two of the protocol's pure functions written in Go, so the rows of
// blobs/names.jsonl and blobs/ranges.jsonl run end to end with no
// TypeScript at all.

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math"
)

type subject func(given map[string]any) (any, error)

var builtins = map[string]subject{
	// A blob's name: "sha256-" and the hex SHA-256 of its stored bytes, the
	// 16-byte salt then the content; its size is the content's.
	"blobs.name": func(given map[string]any) (any, error) {
		salt, err := hex.DecodeString(fmt.Sprint(given["salt"]))
		if err != nil {
			return nil, err
		}
		content, err := hex.DecodeString(fmt.Sprint(given["content"]))
		if err != nil {
			return nil, err
		}
		sum := sha256.Sum256(append(salt, content...))
		return map[string]any{"blob": "sha256-" + hex.EncodeToString(sum[:]), "size": float64(len(content))}, nil
	},
	// The range of a content of `size` a get serves: all of it with no
	// range, else from the offset, both cut at the content's end.
	"blobs.servedRange": func(given map[string]any) (any, error) {
		size, _ := given["size"].(float64)
		r, ok := given["range"].(map[string]any)
		if !ok {
			return map[string]any{"offset": 0.0, "length": size}, nil
		}
		offset := math.Min(r["offset"].(float64), size)
		return map[string]any{"offset": offset, "length": math.Min(r["length"].(float64), size-offset)}, nil
	},
}
