package durable

import (
	"encoding/json"
	"slices"
	"time"

	"intx/event"
	"intx/executor"
	"intx/module"
	"intx/state"
)

// decision is one decision under way: the run with what it has written so
// far applied, and the commands that write it.
type decision struct {
	director *Director
	*state.Run
	at       time.Time
	commands []executor.Command
	err      error

	steps *steps
	// noted is the module's state with what the decision wrote. The state it
	// was given folds no more once an event of the module was erased.
	noted ledger
	// kept are the kept inputs of each kind that no step took, in the order
	// kept; one taken since is passed over.
	kept map[string][]kept
	// early are the steps begun whose answer was there already; each takes
	// it in its turn, in the order begun.
	early []*begun
	// last is the step the function was last handed.
	last string
	// was is what a park of this decision says the run came from.
	was *string
	// others are the gates another director left the run parked at, such as a
	// workflow document: all but that of its last park here.
	others []state.Gate
}

func newDecision(director *Director, s *module.States, cause executor.Cause) *decision {
	d := &decision{director: director, Run: s.Run.Clone(), at: timeOf(cause), noted: s.Of(Module).(ledger), kept: map[string][]kept{}}
	d.steps = stepsOf(d.Run)
	for _, in := range d.noted.Kept {
		if !d.steps.taken[in.InputID] {
			d.kept[in.Kind] = append(d.kept[in.Kind], in)
		}
	}
	return d
}

func timeOf(cause executor.Cause) time.Time {
	at := ""
	switch c := cause.(type) {
	case executor.Started:
		at = c.At
	case executor.Input:
		at = c.Event.At
	case executor.Outcome:
		at = c.Event.At
	}
	t, _ := event.ParseTime(at)
	return t
}

// later is a time so many milliseconds on.
func (d *decision) later(ms int64) string {
	return event.FormatTime(d.at.Add(time.Duration(ms) * time.Millisecond))
}

// decide writes what a cause leads to. A cancel is at once and undoes
// nothing. A function that is over is never run again, and one whose run is
// parked only once it is tried.
func (d *decision) decide(cause executor.Cause) {
	in, _ := cause.(executor.Input)
	if in.Event.Kind == event.KindInputCancel {
		for _, b := range d.steps.all() {
			if b.open() {
				d.append(event.CancelPropagatedData{StepID: b.StepID})
			}
		}
		return
	}
	stop, stopped := in.Event.Data.(event.ModuleInputData)
	stopped = stopped && in.Event.Kind == stopKind
	was := d.noted
	for _, g := range d.ParkedGates() {
		if !d.isParked(was) || g.GateID != changedGate(was.Parks) {
			d.others = append(d.others, g)
		}
	}
	d.was = d.cameFrom()
	answer, denied := d.denial(in)
	switch {
	case was.Ended != nil:
		// A stop has nothing more to stop and is no input to keep, but what the
		// log owes is done at any cause.
		if !stopped {
			d.book(cause)
		}
		d.clearOthers()
		d.undo()
	case stopped:
		d.stop(stop)
	case denied:
		d.deny(answer)
	case d.isParked(was):
		d.whileParked(cause, was)
	default:
		seen := int64(0)
		if last := d.steps.lastSettled(); last != nil {
			seen = last.SettledSeq
		}
		d.bookAll(cause)
		d.clearOthers()
		d.function(seen)
	}
}

// cameFrom is the hash the run last went on under, or nil where that is the
// one it is under now. Under the version that parked it, it never went on, so a
// park that ends hands on what it said, and two bad deploys do not hide the
// good one. The gate says so, and not the record of the park, which can be
// erased.
func (d *decision) cameFrom() *string {
	hash := ""
	if own, open := d.Gate(changedGate(d.noted.Parks)); open && d.isParked(d.noted) {
		if own.Parked != nil {
			hash = own.Parked.WentOnHash
		}
	} else if len(d.others) > 0 {
		hash = d.others[0].Parked.WentOnHash
	} else {
		hash, _ = d.ReplacedHash()
	}
	if hash == "" || hash == *d.Status.DirectorHash {
		return nil
	}
	return &hash
}

// denial is the answer that denies the changed code, at the gate of the run's
// last park or at one another director left.
func (d *decision) denial(in executor.Input) (event.InputAnswerData, bool) {
	a, ok := in.Event.Data.(event.InputAnswerData)
	if !ok || a.Answer.Decision != "denied" {
		return a, false
	}
	own := d.isParked(d.noted) && a.GateID == changedGate(d.noted.Parks)
	return a, own || slices.ContainsFunc(d.others, func(g state.Gate) bool { return g.GateID == a.GateID })
}

// clearOthers clears the gates another director left the run parked at: their
// answers would mean nothing to a function, and nobody else clears them.
func (d *decision) clearOthers() {
	for _, g := range d.others {
		d.append(event.GateClearedData{GateID: g.GateID})
	}
}

// bookAll books a cause, and has a step it set to work again take what came
// since its last attempt: that is the step's whether or not its function
// still fits the log. The undos awaited that may now begin come last.
func (d *decision) bookAll(cause executor.Cause) {
	d.book(cause)
	for d.takeEarly() {
	}
	d.beginAwaited()
}

// isParked says whether the run stands at the gate of its last park.
func (d *decision) isParked(l ledger) bool { return l.Parks > 0 && d.GateOpen(changedGate(l.Parks)) }

// whileParked books what comes, and tries the function again when a person
// approved it or the run is under other code.
func (d *decision) whileParked(cause executor.Cause, l ledger) {
	approved, was, gate := false, l.Parked, changedGate(l.Parks)
	if in, ok := cause.(executor.Input); ok {
		if a, ok := in.Event.Data.(event.InputAnswerData); ok && a.GateID == gate {
			approved = a.Answer.Decision == "approved"
		}
	}
	d.bookAll(cause)
	d.clearOthers()
	if !approved && *d.Status.DirectorHash == was.DirectorHash {
		return
	}
	d.append(event.GateClearedData{GateID: gate})
	d.function(was.Seen)
}

func (d *decision) stop(in event.ModuleInputData) {
	d.stopStep(in.Data, in.InputID, "stopped", reasonOf(in.Data), "the run was stopped")
}

func (d *decision) deny(in event.InputAnswerData) {
	answer := in.Answer
	answer.Sigs = nil
	d.stopStep(marshal(answer), in.InputID, changedCode, answer.Reason, "the function no longer fits its log")
}

// reasonOf is the reason a stop or an answer gives, an empty one too, or nil.
func reasonOf(raw json.RawMessage) *string {
	held, _ := objectOf(raw)
	if !isText(held["reason"]) {
		return nil
	}
	return new(decoded[string](held["reason"]))
}

// stopStep ends the function by the step durable-stop, which there has to
// be since a step is let go by a cancel or by a step that settled.
func (d *decision) stopStep(data json.RawMessage, inputID, code string, reason *string, message string) {
	if l := d.noted; d.isParked(l) {
		d.append(event.GateClearedData{GateID: changedGate(l.Parks)})
	}
	d.clearOthers()
	d.append(event.StepStartedData{StepID: stopStep, Attempt: 1, Input: refOf(json.RawMessage(`{"stop":{}}`))})
	d.append(event.StepCompletedData{StepID: stopStep, Attempt: 1, Output: refOf(data), InputID: inputID})
	d.last = stopStep
	if reason != nil {
		message = *reason
	}
	d.over(event.Failure{Code: code, Message: message}, reason)
}

// over ends a function that failed, was stopped or was denied. Its children
// are asked to stop, so that they undo what they did, and an undo it awaited
// goes on unless it cannot be read: nobody can say what that waits for. They
// are told the reason somebody gave, or else the code: an engine's own words
// would be data in the log of another run.
func (d *decision) over(failure event.Failure, reason *string) {
	if event.UnservedCode(failure.Code) {
		// A child the node failed gave it, and only a node may end a run so.
		failure.Code = codeChildFailed
	}
	if reason == nil {
		reason = &failure.Code
	}
	stop := stopFor(*reason)
	d.letGoAll(d.steps.own, stop)
	d.letGoAll(d.steps.unread, stop)
	d.module(eventEnded, ended{failure})
	for _, b := range d.steps.own {
		if b.record.TimeoutMs > 0 && d.isStopping(b) {
			d.waitForQuiet(b)
		}
	}
	d.undo()
}

// stopFor is the input that asks a child to stop.
func stopFor(reason string) *event.CancelInput {
	return &event.CancelInput{Kind: stopKind, Data: marshal(map[string]string{"reason": reason})}
}

func (d *decision) letGoAll(all []*begun, stop *event.CancelInput) {
	for _, b := range all {
		if b.open() {
			d.letGo(b, stop)
		}
	}
}

// letGo stops a step the function no longer waits for, its child by an input
// or, for nil, by a cancel.
func (d *decision) letGo(b *begun, stop *event.CancelInput) {
	b.early = false
	d.releaseFor(b, stop)
	d.append(event.CancelPropagatedData{StepID: b.StepID, By: d.last})
}

// append writes a decision of the kernel's.
func (d *decision) append(data event.Data) { d.write(executor.Append{Decision: data}, data) }

// module writes an event of this module's.
func (d *decision) module(name string, value any) {
	raw := marshal(value)
	d.noted = reduce(d.noted, module.Event{Class: event.ClassDecision, Name: name, Value: raw}, d.Run).(ledger)
	d.command(executor.Module{Kind: Name + ":" + name, Data: raw})
}

// command writes a command whose event the executor makes, folded here as
// the executor will write it.
func (d *decision) command(c executor.Command) {
	data, err := executor.EventData(c, func() string { return "" })
	if err != nil {
		if d.err == nil {
			d.err = err
		}
		return
	}
	d.write(c, data)
}

func (d *decision) write(c executor.Command, data event.Data) {
	d.commands = append(d.commands, c)
	d.Apply(event.Event{
		V: event.Format, RunID: d.Status.RunID, Seq: d.Head + 1, At: event.FormatTime(d.at), Kind: data.Kind(), Data: data,
	})
	d.steps.follow(data)
}

func marshal(v any) json.RawMessage {
	raw, _ := json.Marshal(v)
	return raw
}

// refOf is a value inline, null where there is nothing.
func refOf(value json.RawMessage) event.Ref {
	if value == nil {
		value = json.RawMessage("null")
	}
	return event.Ref{Ref: "json:" + string(value)}
}

func valueOf(ref *event.Ref) json.RawMessage {
	if ref == nil {
		return json.RawMessage("null")
	}
	return ref.Shown()
}

// takeEarly gives a turn to the first begun of the steps whose answer was
// there when they began, and says whether there was one.
func (d *decision) takeEarly() bool {
	for len(d.early) > 0 {
		b := d.early[0]
		d.early = d.early[1:]
		if !b.early {
			// It was let go before its turn.
			continue
		}
		b.early = false
		d.take(b)
		return true
	}
	return false
}
