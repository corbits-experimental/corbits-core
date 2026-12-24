package durable

import (
	"encoding/json"

	"intx/event"
	"intx/module"
	"intx/schema"
	"intx/state"
)

// Version is the version of the log format this package reads and writes:
// the module's events and input, the step records, the ids, the gate and
// the order of what a decision writes.
const Version = 1

// Name is the module's: the latest director.resolved of a durable
// function's run declares it, and nothing else marks one.
const Name = "durable"

// The module's events and its input, by their local names.
const (
	eventDoubted = "doubted"
	eventKept    = "kept"
	eventLate    = "late"
	eventParked  = "parked"
	eventEnded   = "ended"
	inputStop    = "stop"

	// stopKind is the kind of a stop as the log has it.
	stopKind = "input." + Name + ":" + inputStop
)

// What each of the module's events has to hold. What does not is written by
// no engine, and says no more than its kind. A park may name a reason of a
// later version.
const (
	problemKey = `"problem":{"type":"object","properties":{"why":{"type":"string"},"step":{"type":"string"}},"required":["why"]}`
	failure    = `{"type":"object","properties":{"message":{"type":"string"},"code":{"type":"string"},"rule":{"type":"string"},` +
		`"retryable":{"type":"boolean"},"retryAfterMs":{"type":"number","minimum":0,"maximum":86400000}},"required":["message"]}`
)

var (
	doubtedShape = schema.MustCompile(`{"type":"object","properties":{"step":{"type":"string"}},"required":["step"]}`)
	keptShape    = schema.MustCompile(`{"type":"object","properties":{"inputId":{"type":"string"},"kind":{"type":"string"}},"required":["inputId","kind"]}`)
	lateShape    = doubtedShape
	problemShape = schema.MustCompile(`{"type":"object","properties":{` + problemKey + `},"required":["problem"]}`)
	parkedShape  = schema.MustCompile(`{"type":"object","properties":{` + problemKey +
		`,"seen":{"type":"integer","minimum":0},"directorHash":{"type":"string"},"was":{"type":"string"}},"required":["problem","seen","directorHash"]}`)
	endedShape = schema.MustCompile(`{"type":"object","properties":{"error":` + failure + `},"required":["error"]}`)
)

// Module is the protocol module every durable function carries.
var Module = &module.Module{
	Name:    Name,
	Version: Version,
	Events: map[string]*schema.Shape{
		eventDoubted: doubtedShape,
		eventKept:    keptShape,
		eventLate:    lateShape,
		eventParked:  parkedShape,
		eventEnded:   endedShape,
	},
	Inputs: map[string]*schema.Shape{
		inputStop: schema.MustCompile(`{"type":"object","properties":{"reason":{"type":"string"}}}`),
	},
	State: &module.Reducer{Init: func() any { return ledger{} }, Reduce: reduce},
}

// ledger is what the module's own events say of a run, which the kernel's
// views do not.
type ledger struct {
	// Doubted are the steps an attempt of which was ever in doubt, in the
	// order recorded; doubts says the same by id.
	Doubted []string
	doubts  map[string]bool
	// Late are the outputs that came once a step no longer waited, by step,
	// nil for one that could not be recorded.
	Late   map[string][]json.RawMessage
	Kept   []kept
	Parked *parked
	// Parks counts the times the run was parked, which names the gate of each.
	Parks int
	Ended *event.Failure
	// unread says that one of the events lacks what a reader takes from it.
	unread bool
}

func (l ledger) isDoubted(step string) bool { return l.doubts[step] }

// kept is an input that came when no step waited for it; Data is what the
// step that takes it gives, absent where an event could not hold it.
type kept struct {
	InputID string          `json:"inputId"`
	Kind    string          `json:"kind"`
	Data    json.RawMessage `json:"data,omitzero"`
}

type parked struct {
	parkRequest
	DirectorHash string `json:"directorHash"`
	// Was is the hash the run last went on under, nil where that is none other.
	Was  *string `json:"was,omitzero"`
	Seen int64   `json:"seen"`
}

// parkRequest is what the gate of a parked run shows a person.
type parkRequest struct {
	Problem Problem `json:"problem"`
}

type doubted struct {
	Step string `json:"step"`
}

type late struct {
	Step string `json:"step"`
	// Output is absent where an event could not hold it.
	Output json.RawMessage `json:"output,omitzero"`
}

type ended struct {
	Error event.Failure `json:"error"`
}

// Why a function does not fit the log of its run.
const (
	Unread  = "unread"
	Asks    = "asks"
	Begins  = "begins"
	LetsGo  = "lets-go"
	Gone    = "gone"
	Waits   = "waits"
	EndsNow = "ends"
)

// Problem is why a run is parked: its function, changed under it, is not one
// that could have written its log, or a record of the log cannot be read. Step
// is the step it was seen at.
type Problem struct {
	Why  string `json:"why"`
	Step string `json:"step,omitzero"`
}

// codeUnread is the code of a run that failed with an end that cannot be read.
const codeUnread = "unread"

// reduce folds the module's own events. One that does not hold what it has to
// still happened: passed over, an end would run again a function whose steps
// were undone, and a park would open its gate a second time.
func reduce(s any, e module.Event, _ *state.Run) any {
	l := s.(ledger)
	if e.Class != event.ClassDecision {
		return l
	}
	fits := func(shape *schema.Shape) bool { return len(shape.Check(e.Value)) == 0 }
	switch e.Name {
	case eventDoubted:
		if !fits(doubtedShape) {
			l.unread = true
			return l
		}
		d := decoded[doubted](e.Value)
		l.Doubted = append(l.Doubted[:len(l.Doubted):len(l.Doubted)], d.Step)
		l.doubts = set(l.doubts, d.Step, true)
	case eventLate:
		if fits(lateShape) {
			d := decoded[late](e.Value)
			had := l.Late[d.Step]
			l.Late = set(l.Late, d.Step, append(had[:len(had):len(had)], d.Output))
		}
	case eventKept:
		if fits(keptShape) {
			l.Kept = append(l.Kept[:len(l.Kept):len(l.Kept)], decoded[kept](e.Value))
		}
	case eventParked:
		l.Parks++
		l.Parked = &parked{}
		if fits(parkedShape) {
			*l.Parked = decoded[parked](e.Value)
		} else if fits(problemShape) {
			// A reader takes no more from it than this.
			l.Parked.Problem = decoded[parked](e.Value).Problem
		} else {
			l.unread = true
		}
	case eventEnded:
		if fits(endedShape) {
			l.Ended = new(decoded[ended](e.Value).Error)
		} else {
			l.unread = true
			l.Ended = &event.Failure{Code: codeUnread, Message: "what ended the function cannot be read"}
		}
	}
	return l
}
