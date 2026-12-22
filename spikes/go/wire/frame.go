// Package wire is what every transport of the ports speaks alike: the
// operations and their routes, the statuses a refusal is said with, the
// WebSocket's frames and a body with a head before its bytes.
package wire

import (
	"encoding/binary"
	"errors"
	"fmt"
)

// DataFrameBytes is the most bytes one data frame carries.
const DataFrameBytes = 65_536

// Frame types.
const (
	Call   = "call"
	Answer = "answer"
	Cancel = "cancel"
	Data   = "data"
)

var typeOf = map[string]byte{Call: 1, Answer: 2, Cancel: 3, Data: 4}

// Frame is one WebSocket message. Operation and Token are a call's, Status
// an answer's; Body is what a call, an answer or a data frame carries.
type Frame struct {
	Type      string
	ID        uint32
	Operation string
	Status    uint16
	MediaType string
	Token     string
	Body      []byte
}

// Encode writes a frame: its type, its id, then its fields, each string
// after its length.
func Encode(f Frame) ([]byte, error) {
	out := binary.BigEndian.AppendUint32([]byte{typeOf[f.Type]}, f.ID)
	var err error
	text := func(s string, most int) {
		if len(s) > most || !printable(s) {
			err = fmt.Errorf("a %s frame's string is not printable ASCII of at most %d", f.Type, most)
		}
		if most > 0xFF {
			out = append(out, byte(len(s)>>8))
		}
		out = append(append(out, byte(len(s))), s...)
	}
	switch f.Type {
	case Cancel:
		return out, nil
	case Call:
		text(f.Operation, 0xFF)
		text(f.MediaType, 0xFF)
		text(f.Token, 0xFFFF)
	case Answer:
		out = binary.BigEndian.AppendUint16(out, f.Status)
		text(f.MediaType, 0xFF)
	}
	return append(out, f.Body...), err
}

func printable(s string) bool {
	for i := range len(s) {
		if s[i] < 0x20 || s[i] > 0x7E {
			return false
		}
	}
	return true
}

var errMalformed = errors.New("not a frame of the WebSocket transport")

// Decode reads a frame.
func Decode(raw []byte) (Frame, error) {
	if len(raw) < 5 {
		return Frame{}, fmt.Errorf("%w: it is shorter than its head", errMalformed)
	}
	f, rest := Frame{ID: binary.BigEndian.Uint32(raw[1:])}, raw[5:]
	short := false
	number := func(width int) int {
		if len(rest) < width {
			short, rest = true, nil
			return 0
		}
		n := 0
		for _, b := range rest[:width] {
			n = n<<8 | int(b)
		}
		rest = rest[width:]
		return n
	}
	text := func(width int) string {
		n := number(width)
		if short || len(rest) < n || !printable(string(rest[:n])) {
			short = true
			return ""
		}
		s := string(rest[:n])
		rest = rest[n:]
		return s
	}
	switch raw[0] {
	case typeOf[Call]:
		f.Type, f.Operation, f.MediaType, f.Token = Call, text(1), text(1), text(2)
	case typeOf[Answer]:
		f.Type, f.Status, f.MediaType = Answer, uint16(number(2)), text(1)
	case typeOf[Cancel]:
		f.Type, short = Cancel, len(rest) > 0
	case typeOf[Data]:
		f.Type, short = Data, len(rest) > DataFrameBytes
	default:
		short = true
	}
	if short {
		return Frame{}, fmt.Errorf("%w: a type %d frame of %d bytes", errMalformed, raw[0], len(raw))
	}
	f.Body = rest
	return f, nil
}
