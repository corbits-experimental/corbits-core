package durable

import (
	"encoding/json"
	"fmt"
	"slices"

	"intx/event"
	"intx/executor"
	"intx/schema"
	"intx/state"
)

// codeNotUndone is the code of a run that failed and left an effect behind.
const codeNotUndone = "not-undone"

// undo goes on with taking back what a function that is over did, one step
// at a time, the last begun first, and then fails the run. It reads the log
// alone, so any engine goes on with it.
func (d *decision) undo() {
	d.letGoUnread()
	for _, b := range d.steps.all() {
		// The run's end would cancel a child in the midst of its own undos, and
		// an undo at work may be one the function awaited, of any step.
		if d.isStopping(b) || b.open() {
			return
		}
	}
	l := d.noted
	for _, b := range slices.Backward(d.steps.own) {
		if d.steps.undoOf(b.StepID) == nil {
			if !l.owed(b, true, false) {
				continue
			}
			if d.waitsForQuiet(b) {
				return
			}
			d.beginUndo(b)
		}
		// One the code does not carry has failed already.
		if d.steps.undoOf(b.StepID).open() {
			return
		}
	}
	failure := *l.Ended
	if undo := d.steps.notUndone(); undo != nil {
		failure = event.Failure{Code: codeNotUndone, Message: fmt.Sprintf("%s did not complete, after: %s", undo.StepID, failure.Message)}
	}
	d.command(executor.Fail{Error: failure})
}

// letGoUnread lets go of the steps still open that cannot be read, where an
// engine ended the function and left them or they were spoiled since.
func (d *decision) letGoUnread() {
	if !slices.ContainsFunc(d.steps.unread, (*begun).open) {
		return
	}
	reason := d.noted.Ended.Code
	if stop := d.steps.byID[stopStep]; stop != nil {
		d.last = stopStep
		if given := reasonOf(valueOf(stop.Output)); given != nil {
			reason = *given
		}
	} else if last := d.steps.lastSettled(); last != nil {
		d.last = last.StepID
	}
	d.letGoAll(d.steps.unread, stopFor(reason))
}

// isStopping says whether a step's child is waited for to end by the stop it
// was asked for.
func (d *decision) isStopping(b *begun) bool {
	_, stopping := d.steps.stopping(b)
	return stopping
}

// waitsForQuiet says whether an undo has to wait: an undo that ran before
// what it undoes would undo nothing.
func (d *decision) waitsForQuiet(b *begun) bool {
	if !d.steps.inFlight(b) {
		d.clear(quietID(b.StepID))
		return false
	}
	if b.record.TimeoutMs == 0 {
		return true
	}
	t, set := d.Timer(quietID(b.StepID))
	if !set {
		d.waitForQuiet(b)
	}
	return !t.Fired
}

func (d *decision) waitForQuiet(b *begun) {
	d.append(event.TimerSetData{TimerID: quietID(b.StepID), At: d.later(b.record.TimeoutMs)})
}

// seekUndo is an attempt of a step that awaits the undo of another.
func (d *decision) seekUndo(b *begun, of string) {
	undo := d.steps.undoOf(of)
	undone := d.steps.byID[of]
	switch {
	case undo != nil && undo.open():
	case undo != nil, undone == nil, !d.noted.owed(undone, true, false):
		d.wait(b)
	case !d.waitsForQuiet(undone):
		d.beginUndo(undone)
	}
}

// takeUndo settles a step by what became of the undo it awaits: by null
// where the undone step was owed none.
func (d *decision) takeUndo(b *begun, of string) {
	undo := d.steps.undoOf(of)
	switch {
	case undo == nil:
		d.complete(b, json.RawMessage("null"), "")
	case undo.isErased():
		d.fail(b, event.Failure{Code: codeUnread, Message: "what " + undo.StepID + " gave was erased"})
	case undo.Phase == state.PhaseCompleted:
		d.complete(b, valueOf(undo.Output), "")
	default:
		d.fail(b, *undo.Error)
	}
}

// tell settles the steps that await an undo which settled for good.
func (d *decision) tell(undo *begun) {
	for _, b := range d.steps.undoing[undo.StepID] {
		if b.running() {
			of, _ := b.record.undoes()
			d.takeUndo(b, of)
		}
	}
}

// beginAwaited begins the undos awaited that need wait no longer.
func (d *decision) beginAwaited() {
	if len(d.steps.undoing) == 0 {
		return
	}
	for _, b := range d.steps.own {
		if of, ok := b.record.undoes(); ok && b.running() && !b.early && d.steps.undoOf(of) == nil {
			// It was owed when it was asked for, though the doubt that said so may be
			// one that cannot be read.
			if undone := d.steps.byID[of]; undone != nil && undone.record.Undo != nil && !d.waitsForQuiet(undone) {
				d.beginUndo(undone)
			}
		}
	}
}

// giveUpUndo leaves an undo not begun to be made or not as it was before a
// step asked for it, unless another step still awaits it.
func (d *decision) giveUpUndo(b *begun, of string) {
	awaited := func(other *begun) bool { return other != b && other.running() }
	if d.steps.undoOf(of) == nil && !slices.ContainsFunc(d.steps.undoing[undoID(of)], awaited) {
		d.clear(quietID(of))
	}
}

// beginUndo begins the step that undoes b.
func (d *decision) beginUndo(b *begun) {
	d.start(undoID(b.StepID), d.noted.undoRecord(b))
}

// undoRecord is the record of the step that undoes b, told what b gave
// where its author asked for that and it is known. It is made from what the
// log holds, which may say more than this version reads.
func (l ledger) undoRecord(b *begun) json.RawMessage {
	raw, _ := b.Input.Value()
	held, _ := objectOf(raw)
	r, _ := objectOf(held["undo"])
	delete(r, "outputAs")
	key, with := b.record.Undo.OutputAs, b.record.Undo.with()
	// The output stands within the object that holds it.
	if output, known := l.output(b); key != nil && with != nil && known && depth(output) < deepest {
		told := set(decoded[object](*with), *key, output)
		for _, kind := range undoKinds {
			if ask, ok := r[kind]; ok {
				r[kind] = marshal(set(decoded[object](ask), "with", marshal(told)))
			}
		}
	}
	return marshal(r)
}

// output is what a step gave, when all its attempts that gave something
// gave one value: two that differ may be two effects, and so may one that
// could not be recorded or was erased.
func (l ledger) output(b *begun) (output json.RawMessage, known bool) {
	given := slices.Clone(l.Late[b.StepID])
	if b.Phase == state.PhaseCompleted {
		given = append(given, valueOf(b.Output))
	}
	if len(given) == 0 || b.isErased() || slices.ContainsFunc(given, func(one json.RawMessage) bool { return one == nil }) {
		return nil, false
	}
	for _, other := range given[1:] {
		if !schema.EqualJSON(given[0], other) {
			return nil, false
		}
	}
	return given[0], true
}
