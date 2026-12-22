package event

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"hash/fnv"
)

// Hash64 is the 64-bit FNV-1a of text, as 16 hex digits: short and the same
// everywhere, for ids, never for proof.
func Hash64(text string) string {
	h := fnv.New64a()
	_, _ = h.Write([]byte(text))
	return fmt.Sprintf("%016x", h.Sum64())
}

// EnvelopeHash names a sealed envelope: its SHA-256 in hex.
func EnvelopeHash(envelope string) string {
	sum := sha256.Sum256([]byte(envelope))
	return hex.EncodeToString(sum[:])
}

// The codes only a node fails a run with, one whose work no executor took
// in time (§3.1).
const (
	CodeScheduleToStart    = "schedule-to-start-exceeded"
	CodeUnservedAfterStart = "unserved-after-start"
)

// UnservedCode says whether a failure's code is only a node's to give.
func UnservedCode(code string) bool {
	return code == CodeScheduleToStart || code == CodeUnservedAfterStart
}
