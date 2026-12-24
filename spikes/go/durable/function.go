package durable

import (
	"cmp"
	"encoding/json"
	"slices"

	"intx/event"
	"intx/executor"
	"intx/schema"
	"intx/state"
)

// function runs the function from its start: against the log until it stands
// where it stood, and then on, writing what it asks for. seen is the
// settledSeq of the last step it was handed before this decision. A log that
// holds no step of its is one no function ran against, whatever director the
// run had before: every wait is for a step.
func (d *decision) function(seen int64) {
	input := d.input()
	if lost := d.steps.lost(); lost != nil {
		d.park(Problem{Unread, lost.StepID}, seen)
		return
	}
	r := newReplay(d, func(f *Flow) (any, error) { return d.director.function(f, input) })
	defer r.end()
	r.start()
	if len(d.steps.own) > 0 {
		if problem := d.against(r, seen); problem != nil {
			d.park(*problem, seen)
			return
		}
	} else {
		d.record(r)
	}
	// The list grows as steps settle while the function goes on.
	next := d.settledAfter(seen)
	for !r.root.done {
		if next < len(d.steps.settled) {
			b := d.steps.settled[next]
			next++
			if d.hand(r, b) {
				d.record(r)
			}
			continue
		}
		if !d.takeEarly() {
			return
		}
	}
	d.finish(r.root)
}

// input is what the function is given. A child is given what its parent gave
// it, not the wrapper its node starts it with.
func (d *decision) input() json.RawMessage {
	if parent, ok := d.Parent(); ok {
		return valueOf(&parent.Input)
	}
	if d.Status.Trigger != nil && d.Status.Trigger.Payload != nil {
		return d.Status.Trigger.Payload
	}
	return json.RawMessage("null")
}

// hand gives the function a settled step, unless it let the step go.
func (d *decision) hand(r *replay, b *begun) bool {
	if !r.waits(b.StepID) {
		return false
	}
	d.last = b.StepID
	if b.Phase == state.PhaseFailed {
		r.hand(r.byID[b.StepID], nil, b.Error)
	} else {
		r.hand(r.byID[b.StepID], valueOf(b.Output), nil)
	}
	return true
}

// settledAfter is where, among the steps settled, those past a seq begin.
func (d *decision) settledAfter(seq int64) int {
	at, _ := slices.BinarySearchFunc(d.steps.settled, seq+1, func(b *begun, seq int64) int { return cmp.Compare(b.SettledSeq, seq) })
	return at
}

// record writes what the function did since it was last handed a step.
func (d *decision) record(r *replay) {
	if r.root.done {
		// What it let go on its way out is let go by its end.
		return
	}
	for _, a := range r.letsGo() {
		// One that settled while the run was parked is only passed over.
		if b := d.steps.byID[a.id]; b.open() {
			d.letGo(b, nil)
		}
	}
	for _, a := range r.begins() {
		a.record.N = int64(len(d.steps.own) + 1)
		d.start(a.id, marshal(a.record))
		a.record = d.steps.byID[a.id].record
	}
}

// finish ends a function that returned or failed.
func (d *decision) finish(root *task) {
	if root.err != nil {
		d.over(failureOf(root.err), nil)
		return
	}
	output, err := json.Marshal(root.value)
	if err == nil {
		output, err = schema.Doubles(output)
	}
	if err != nil {
		d.over(failureOf(err), nil)
		return
	}
	d.letGoAll(d.steps.all(), nil)
	ref := refOf(output)
	d.command(executor.Complete{Output: &ref})
}

// against replays the function up to where it stood, and is the first way
// it does not fit the log, or nil.
func (d *decision) against(r *replay, seen int64) *Problem {
	if p := d.misfit(r); p != nil {
		return p
	}
	for _, next := range d.steps.settled[:d.settledAfter(seen)] {
		if r.byID[next.StepID] == nil {
			return &Problem{Gone, next.StepID}
		}
		if d.hand(r, next) {
			if p := d.misfit(r); p != nil {
				return p
			}
		}
	}
	for _, b := range d.steps.own {
		if r.byID[b.StepID] == nil {
			return &Problem{Gone, b.StepID}
		}
		if b.Phase == state.PhaseCancelled && r.waits(b.StepID) {
			return &Problem{Waits, b.StepID}
		}
	}
	return nil
}

// misfit looks at what the function did since it was last handed a step.
func (d *decision) misfit(r *replay) *Problem {
	if r.root.done {
		return &Problem{Why: EndsNow}
	}
	for _, a := range r.letsGo() {
		if d.steps.byID[a.id].open() {
			return &Problem{LetsGo, a.id}
		}
	}
	for _, a := range r.begins() {
		b := d.steps.byID[a.id]
		if b == nil {
			return &Problem{Begins, a.id}
		}
		if !a.record.same(b.record) {
			return &Problem{Asks, a.id}
		}
		// A step already begun keeps the record it was begun with.
		a.record = b.record
	}
	return nil
}

// park leaves the run for a person, or for code that fits.
func (d *decision) park(p Problem, seen int64) {
	under := event.Parked{DirectorHash: *d.Status.DirectorHash, WentOnHash: *d.Status.DirectorHash}
	if d.was != nil {
		under.WentOnHash = *d.was
	}
	d.module(eventParked, parked{parkRequest{p}, under.DirectorHash, d.was, seen})
	d.append(event.GateOpenedData{
		GateID:  changedGate(d.noted.Parks),
		Type:    "approval",
		Request: marshal(parkRequest{p}),
		Parked:  &under,
	})
}
