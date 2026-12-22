package node

import (
	"fmt"
	"slices"

	"intx/event"
	"intx/payload"
	"intx/port"
	"intx/state"
)

// Waited is how long a store says a run's work has waited.
type Waited struct {
	WaitedMs int64 `json:"waitedMs"`
}

// Seen is what the stores say of a run's work: whether a lease is held,
// since when it is not, since when an input is due, and which inputs are;
// Inputs is nil when the inbox was not read.
type Seen struct {
	Held      bool            `json:"held"`
	Abandoned *Waited         `json:"abandoned"`
	Waiting   *Waited         `json:"waiting"`
	Inputs    []port.NewInput `json:"inputs"`
}

// cancelBoundMs bounds the wait of a cancelled run that names no bound.
const cancelBoundMs = 5_000

// Settlement is how a node settles a run nobody serves: what it appends,
// and the inputs it acks.
type Settlement struct {
	Append []Draft
	Ack    []string
}

// unrecorded says an input would leave no event: the run has it already,
// or it is the firing of a timer the run let go of.
func unrecorded(s *state.Run, in port.NewInput) bool {
	if s.InputIDs[in.Data.ID()] {
		return true
	}
	timer, ok := in.Data.(event.InputTimerData)
	return ok && (s.Ended() || !s.TimerHeld(timer.TimerID))
}

func pending(s *state.Run, inputs []port.NewInput) []port.NewInput {
	return slices.DeleteFunc(slices.Clone(inputs), func(in port.NewInput) bool { return unrecorded(s, in) })
}

func isCancel(in port.NewInput) bool { return in.Kind == event.KindInputCancel }

// bound is how long a run's work may wait, 0 for as long as it takes.
func bound(s *state.Run, inputs []port.NewInput) int64 {
	switch {
	case s.Status.ScheduleToStartMs > 0:
		return s.Status.ScheduleToStartMs
	case slices.ContainsFunc(pending(s, inputs), isCancel):
		return cancelBoundMs
	}
	return 0
}

// dueIn is how long until a run's work has waited its bound; ok is false
// for a run with no bound or no work waiting.
func dueIn(s *state.Run, seen Seen) (ms int64, ok bool) {
	limit := bound(s, seen.Inputs)
	if seen.Held || limit == 0 {
		return 0, false
	}
	waited, waits := int64(0), false
	if !s.Ended() && (s.Head == 1 || len(s.InFlight) > 0) && seen.Abandoned != nil {
		waited, waits = seen.Abandoned.WaitedMs, true
	}
	if (seen.Inputs == nil || len(pending(s, seen.Inputs)) > 0) && seen.Waiting != nil {
		waited, waits = max(waited, seen.Waiting.WaitedMs), true
	}
	return limit - waited, waits
}

// SettleUnserved decides what a node does of a run nobody has served in
// time: a cancelled run is ended by its cancel, any other failed, and an
// ended run's inputs refused. Before then only stale inputs are acked.
func SettleUnserved(s *state.Run, seen Seen) Settlement {
	out := Settlement{Append: []Draft{}, Ack: []string{}}
	if seen.Held {
		return out
	}
	due, waits := dueIn(s, seen)
	settles := waits && due <= 0
	for _, in := range seen.Inputs {
		if settles || unrecorded(s, in) {
			out.Ack = append(out.Ack, in.Data.ID())
		}
	}
	if !settles {
		return out
	}
	taken := pending(s, seen.Inputs)
	cancel := slices.IndexFunc(taken, isCancel)
	switch {
	case s.Ended():
		cancel = -1
	case cancel >= 0:
		in := taken[cancel]
		out.Append = append(out.Append, draftOf(in.Kind, in.Data, in.Blobs), draftOf(event.KindRunCancelled, event.RunCancelledData{}, nil))
	default:
		out.Append = append(out.Append, exceeded(s, bound(s, seen.Inputs)))
	}
	for i, in := range taken {
		if i == cancel || in.Kind == event.KindInputTimer {
			continue
		}
		out.Append = append(out.Append, draftOf(event.KindInputRefused, event.InputRefusedData{
			InputID: in.Data.ID(), Of: in.Kind, Code: "run-ended", Message: fmt.Sprintf("run %s has ended", s.Status.RunID),
		}, nil))
	}
	return out
}

func exceeded(s *state.Run, bound int64) Draft {
	code := event.CodeUnservedAfterStart
	if s.Head == 1 {
		code = event.CodeScheduleToStart
	}
	return draftOf(event.KindRunFailed, event.RunFailedData{Error: event.Failure{
		Code: code, Message: fmt.Sprintf("no executor took up run %s's work within %d ms", s.Status.RunID, bound),
	}}, nil)
}

// refusedSpills are the blobs that hold values of the inputs a settlement
// refuses, which nothing names once they are acked.
func (s Settlement) refusedSpills(inputs []port.NewInput) []string {
	refused := map[string]bool{}
	for _, d := range s.Append {
		if r, ok := d.Data.(event.InputRefusedData); ok {
			refused[r.InputID] = true
		}
	}
	var blobs []string
	for _, in := range inputs {
		if refused[in.Data.ID()] {
			for _, b := range payload.ValueEntries(payload.OfInput(in)) {
				blobs = append(blobs, b.Blob)
			}
		}
	}
	return blobs
}
