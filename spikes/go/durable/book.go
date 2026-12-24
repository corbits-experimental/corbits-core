package durable

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"intx/event"
	"intx/executor"
	"intx/port"
	"intx/state"
)

// book records what a cause means for the steps, whether or not their
// function is run after it.
func (d *decision) book(cause executor.Cause) {
	switch c := cause.(type) {
	case executor.Outcome:
		d.answered(c)
	case executor.Input:
		switch in := c.Event.Data.(type) {
		case event.InputTimerData:
			d.fired(in.TimerID)
		case event.InputAnswerData:
			answer := in.Answer
			answer.Sigs = nil
			// The gate says whose it is, though the step's record may not.
			if b := d.steps.byID[in.GateID]; b != nil && b.running() {
				d.complete(b, marshal(answer), in.InputID)
			}
		case event.InputChildEndedData:
			d.childEnded(in)
		case event.InputSignalData:
			d.signalled(in)
		case event.InputMessageData:
			b, ok := d.waiting(func(b *begun) bool { return b.record.Message != nil })
			d.received(b, ok, kept{in.InputID, c.Event.Kind, contentOf(in.Message)})
		case event.ModuleInputData:
			b, ok := d.waiting(func(b *begun) bool { return b.record.Input != nil && b.record.Input.Kind == c.Event.Kind })
			d.received(b, ok, kept{in.InputID, c.Event.Kind, in.Data})
		}
	}
}

// waiting is the first step begun that is under way and matches.
func (d *decision) waiting(matches func(*begun) bool) (*begun, bool) {
	for _, b := range d.steps.all() {
		if b.running() && matches(b) {
			return b, true
		}
	}
	return nil, false
}

// received gives an input to the step that waits for it, or keeps it.
func (d *decision) received(b *begun, waited bool, in kept) {
	if waited {
		d.complete(b, in.Data, in.InputID)
		return
	}
	if depth(in.Data) > deepestNoted {
		in.Data = nil
	}
	d.module(eventKept, in)
	d.kept[in.Kind] = append(d.kept[in.Kind], in)
}

func contentOf(message json.RawMessage) json.RawMessage {
	m, _ := objectOf(message)
	for _, key := range []string{"content", "payload"} {
		if value, ok := m[key]; ok {
			return value
		}
	}
	return json.RawMessage("null")
}

// signalled completes the step whose await the signal took: the kernel
// paired them, and the await it took is no longer among those held.
func (d *decision) signalled(in event.InputSignalData) {
	b, ok := d.waiting(func(b *begun) bool {
		return b.record.Signal != nil && b.record.Signal.Name == in.SignalName && sameOptional(b.record.Signal.Of, in.CorrelationID) &&
			!slices.ContainsFunc(d.Signals.Awaited, func(a event.SignalAwaitedData) bool { return a.StepID == b.StepID })
	})
	if ok {
		d.complete(b, in.Payload, "")
	}
}

func (d *decision) childEnded(in event.InputChildEndedData) {
	spawned := d.Children[in.ChildRunID]
	for _, b := range d.steps.all() {
		if b.StepID != spawned.StepID {
			continue
		}
		for k := 1; k <= b.Attempt; k++ {
			if childRunID(d.Status.RunID, b.StepID, k) != in.ChildRunID {
				continue
			}
			var failure *event.Failure
			if in.End.Status != state.Completed {
				failure = in.End.Error
				if failure == nil {
					failure = &event.Failure{Code: "child-" + in.End.Status, Message: fmt.Sprintf("child run %s ended %s", in.ChildRunID, in.End.Status)}
				}
			}
			// A child cut off undid nothing, and one not undone says so: what it
			// did may stand, unless this step itself had it stop.
			cutOff := in.End.Status == state.Cancelled && !spawned.CancelRequested ||
				in.End.Status == state.Failed && failure.Code == codeNotUndone
			d.gave(b, k, valueOf(in.End.Output), failure, cutOff)
			if spawned.CancelInput != nil {
				d.clear(quietID(b.StepID))
			}
			return
		}
	}
}

func (d *decision) answered(c executor.Outcome) {
	out := c.Event.Data.(event.OutcomeData)
	for _, b := range d.steps.all() {
		if !strings.HasPrefix(out.IntentID, b.StepID) {
			continue
		}
		for k := 1; k <= b.Attempt; k++ {
			if callID(b.StepID, k) == out.IntentID {
				d.spent(c)
				raw, failure := read(out)
				d.gave(b, k, raw, failure, false)
				return
			}
		}
	}
}

// spent records the usage of a model's answer, which is paid for whether or
// not the step still waits.
func (d *decision) spent(c executor.Outcome) {
	out := c.Event.Data.(event.OutcomeData)
	if out.Kind() != outcomeOfPrompt || !out.Result.OK {
		return
	}
	answer := decoded[port.InferenceOutput](out.Result.Output)
	source := answer.Served
	if source == nil {
		asked, _ := c.Intent.Data.(event.IntentData)
		source = new(decoded[port.InferenceIssued](asked.Input).Source)
	}
	d.append(event.UsageRecordedData{Usage: answer.Usage, Source: *source})
}

const (
	outcomeOfCall   = "outcome.tools.run"
	outcomeOfPrompt = "outcome.inference.complete"
)

// read is what a call's outcome gives its step. The kind of the outcome says
// how it is read, since the step's record may be one that cannot be.
func read(out event.OutcomeData) (json.RawMessage, *event.Failure) {
	switch {
	case !out.Result.OK:
		return nil, out.Result.Error
	case out.Kind() == outcomeOfCall:
		return toolGave(decoded[port.ToolsRunOutput](out.Result.Output).Result)
	case out.Kind() == outcomeOfPrompt:
		return wordsOf(decoded[port.InferenceOutput](out.Result.Output).Turn.Content)
	}
	return out.Result.Output, nil
}

// wordsOf is what a model's turn says, a failure where it declined to.
func wordsOf(blocks []event.Block) (json.RawMessage, *event.Failure) {
	words := event.TextOf(blocks)
	if slices.ContainsFunc(blocks, func(b event.Block) bool { return b.Type() == "refusal" || b.Type() == "safety_rating" }) {
		return nil, &event.Failure{Code: "refused", Message: words}
	}
	return marshal(words), nil
}

func toolGave(r port.ToolResult) (json.RawMessage, *event.Failure) {
	switch {
	case r.Error != nil:
		return nil, &event.Failure{
			Code: r.Error.Code, Message: r.Error.Message, Retryable: r.Error.Retryable, RetryAfterMs: r.Error.RetryAfterMs,
		}
	case r.IsError != nil && *r.IsError:
		return nil, &event.Failure{Code: "tool-error", Message: event.ContentText(r.Content)}
	case r.Pending != nil:
		return nil, &event.Failure{Code: "pending", Message: "the tool waits for an outside answer"}
	}
	return r.Content, nil
}

// gave settles the step an attempt's answer is for, or records an output
// that came once the step no longer waited for it, if its undo asks for one.
// cutOff says that it failed since its child was.
func (d *decision) gave(b *begun, attempt int, raw json.RawMessage, failure *event.Failure, cutOff bool) {
	switch {
	case b.running() && attempt == b.Attempt && failure != nil:
		d.failed(b, *failure, b.record.doubts(*failure) || cutOff && b.record.Child != nil)
	case b.running() && attempt == b.Attempt:
		d.complete(b, raw, "")
	case failure == nil && b.record.Undo != nil && b.record.Undo.OutputAs != nil:
		if depth(raw) > deepestNoted {
			raw = nil
		}
		d.module(eventLate, late{b.StepID, raw})
	}
}

// deepestNoted is how deep a value an event of the module can hold may nest:
// an event nests 64 deep at most, and three of those lie around it.
const deepestNoted = 61

func (d *decision) fired(timerID string) {
	for _, b := range d.steps.all() {
		switch {
		case !strings.Contains(timerID, b.StepID):
		case b.running() && timerID == sleepID(b.StepID):
			d.complete(b, json.RawMessage("null"), "")
			return
		case b.running() && timerID == timeoutID(b.StepID, b.Attempt):
			d.release(b)
			d.fail(b, event.Failure{Code: "timeout", Message: b.record.waited()})
			return
		case b.Phase == state.PhasePending && !b.unread && timerID == retryID(b.StepID, b.Attempt):
			d.attempt(b.StepID, b.Attempt, *b.Input)
			return
		case timerID == quietID(b.StepID):
			if child, stopping := d.steps.stopping(b); stopping {
				d.append(event.ChildCancelRequestedData{ChildRunID: child})
			}
			return
		}
	}
}

func (d *decision) complete(b *begun, output json.RawMessage, inputID string) {
	d.release(b)
	d.append(event.StepCompletedData{StepID: b.StepID, Attempt: b.Attempt, Output: refOf(output), InputID: inputID})
	d.tell(b)
}

func (d *decision) fail(b *begun, f event.Failure) { d.failed(b, f, b.record.doubts(f)) }

// failed ends an attempt, and schedules another where the record says so.
// isDoubted says that the attempt may have had its effect.
func (d *decision) failed(b *begun, f event.Failure, isDoubted bool) {
	d.release(b)
	again := b.record.again(b.Attempt, f, isDoubted)
	d.append(event.StepFailedData{StepID: b.StepID, Attempt: b.Attempt, Error: f, RetriesExhausted: !again})
	if isDoubted && !d.noted.isDoubted(b.StepID) {
		d.module(eventDoubted, doubted{b.StepID})
	}
	if !again {
		d.tell(b)
		return
	}
	next := b.Attempt + 1
	timer, at := retryID(b.StepID, next), event.FormatTime(d.at.Add(b.record.wait(next, f)))
	d.append(event.TimerSetData{TimerID: timer, At: at})
	d.append(event.StepAttemptScheduledData{StepID: b.StepID, NextAttempt: next, TimerID: timer, FireAt: at})
}

// release gives up what a step holds.
func (d *decision) release(b *begun) { d.releaseFor(b, nil) }

// releaseFor gives up what a step holds: its timers, its gate, its wait and
// its child, asked to stop by an input or, for nil, cancelled. The order is
// the format's.
func (d *decision) releaseFor(b *begun, stop *event.CancelInput) {
	d.clear(timeoutID(b.StepID, b.Attempt))
	d.clear(retryID(b.StepID, b.Attempt))
	d.clear(sleepID(b.StepID))
	if of, ok := b.record.undoes(); ok {
		d.giveUpUndo(b, of)
	}
	if d.GateOpen(b.StepID) {
		d.append(event.GateClearedData{GateID: b.StepID})
	}
	// A step awaits one signal at most.
	if i := slices.IndexFunc(d.Signals.Awaited, func(a event.SignalAwaitedData) bool { return a.StepID == b.StepID }); i >= 0 {
		d.append(event.SignalAbandonedData(d.Signals.Awaited[i]))
	}
	if b.record.Child == nil && !b.unread {
		return
	}
	child := childRunID(d.Status.RunID, b.StepID, b.Attempt)
	if c, ok := d.Children[child]; ok && c.Status == "" && !c.CancelRequested {
		d.append(event.ChildCancelRequestedData{ChildRunID: child, Input: stop})
	}
}

// clear clears a timer that is set and has not fired.
func (d *decision) clear(timerID string) {
	if d.TimerHeld(timerID) {
		d.append(event.TimerClearedData{TimerID: timerID})
	}
}

// start begins a step by its record.
func (d *decision) start(id string, r json.RawMessage) { d.attempt(id, 1, refOf(r)) }

// attempt begins an attempt of a step, its record the same as at the first.
// One the code cannot make, since other code took the run over or an undo is
// told an output its module refuses, fails at once.
func (d *decision) attempt(id string, attempt int, input event.Ref) {
	d.append(event.StepStartedData{StepID: id, Attempt: attempt, Input: input})
	b := d.steps.byID[id]
	r := b.record
	if lack := d.lacks(r); lack != nil {
		d.fail(b, event.Failure{Code: codeNotCarried, Message: lack.Message})
		return
	}
	if r.TimeoutMs > 0 {
		d.append(event.TimerSetData{TimerID: timeoutID(id, attempt), At: d.later(r.TimeoutMs)})
	}
	call := callID(id, attempt)
	switch {
	case r.Call != nil:
		d.command(executor.Issue{Port: "tools", Op: "run", IntentID: call, Input: port.ToolsRunInput{
			Call: event.ToolCall{ID: call, Name: r.Call.Tool, Arguments: r.Call.With}, Grants: []json.RawMessage{},
		}})
	case r.Op != nil:
		d.command(executor.Module{
			Kind: "intent." + r.Op.Module + ":" + r.Op.Op, Data: r.Op.With, IntentID: call, Key: d.Status.RunID + "/call-" + id,
		})
	case r.Child != nil:
		d.append(event.ChildSpawnedData{
			StepID: id, ChildRunID: childRunID(d.Status.RunID, id, attempt),
			DirectorRef: r.Child.Director, DirectorHash: r.Child.Hash, Input: refOf(r.Child.With),
		})
	case r.Prompt != nil:
		d.command(executor.Issue{Port: "inference", Op: "complete", IntentID: call, Input: port.InferenceIssued{
			Source:  r.Prompt.Source,
			Turns:   []event.Turn{{Role: "user", Content: []event.Block{event.TextBlock(r.Prompt.About)}, At: event.FormatTime(d.at)}},
			Tools:   []event.ToolDefinition{},
			Options: marshal(map[string]string{"systemPrompt": r.Prompt.Instructions}),
		}})
	case r.Gate != nil:
		g := event.GateOpenedData{GateID: id, Type: r.Gate.Type, StepID: id, Request: r.Gate.Request}
		if r.TimeoutMs > 0 {
			// Whoever is asked can see until when an answer counts.
			g.ExpiresAt = d.later(r.TimeoutMs)
		}
		d.append(g)
	case r.Sleep != nil:
		d.append(event.TimerSetData{TimerID: sleepID(id), At: event.FormatTime(d.at.Add(time.Duration(r.Sleep.Ms) * time.Millisecond))})
	case r.Until != nil:
		d.append(event.TimerSetData{TimerID: sleepID(id), At: r.Until.At})
	case r.isUndoing():
		d.seekUndo(b, *r.Undo.Step)
	case d.isThere(r):
		d.wait(b)
	default:
		d.await(id, r)
	}
}

// wait has a step wait for its turn to take the answer that is there.
func (d *decision) wait(b *begun) {
	b.early = true
	d.early = append(d.early, b)
}

// await waits for what a signal, a message or a module's input brings. The
// kernel pairs no signal with the last two; the wait says to whoever reads
// the state what the run needs.
func (d *decision) await(id string, r record) {
	switch {
	case r.Signal != nil:
		d.append(event.SignalAwaitedData{StepID: id, SignalName: r.Signal.Name, CorrelationID: r.Signal.Of})
	case r.Message != nil:
		d.append(event.SignalAwaitedData{StepID: id, SignalName: event.KindInputMessage})
	case r.Input != nil:
		d.append(event.SignalAwaitedData{StepID: id, SignalName: r.Input.Kind})
	}
}

// isThere says whether the answer of a step came before the step.
func (d *decision) isThere(r record) bool {
	if r.Signal != nil {
		_, ok := d.earlySignal(r)
		return ok
	}
	_, ok := d.earlyInput(r)
	return ok || r.Now != nil
}

func (d *decision) earlySignal(r record) (state.Unmatched, bool) {
	i := slices.IndexFunc(d.Signals.Unmatched, func(u state.Unmatched) bool {
		return u.SignalName == r.Signal.Name && sameOptional(u.CorrelationID, r.Signal.Of)
	})
	if i < 0 {
		return state.Unmatched{}, false
	}
	return d.Signals.Unmatched[i], true
}

func (d *decision) earlyInput(r record) (kept, bool) {
	kind := event.KindInputMessage
	switch {
	case r.Input != nil:
		kind = r.Input.Kind
	case r.Message == nil:
		return kept{}, false
	}
	queue := d.kept[kind]
	for len(queue) > 0 && d.steps.taken[queue[0].InputID] {
		queue = queue[1:]
	}
	if d.kept[kind] = queue; len(queue) == 0 {
		return kept{}, false
	}
	return queue[0], true
}

// take is a step's turn to take the answer that was there when it began. A
// step before it may have taken that, and then it waits like any other.
func (d *decision) take(b *begun) {
	if of, ok := b.record.undoes(); ok {
		d.takeUndo(b, of)
		return
	}
	if b.record.Signal != nil {
		signal, ok := d.earlySignal(b.record)
		d.await(b.StepID, b.record)
		if ok {
			d.complete(b, signal.Payload, "")
		}
		return
	}
	if b.record.Now != nil {
		d.complete(b, marshal(event.FormatTime(d.at)), "")
		return
	}
	if in, ok := d.earlyInput(b.record); ok {
		d.complete(b, in.Data, in.InputID)
		return
	}
	d.await(b.StepID, b.record)
}
