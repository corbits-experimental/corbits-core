package executor

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"strings"

	"intx/event"
	"intx/state"
	"intx/transition"
)

// batch stages the events of one cause over a copy of the run's state, so
// each is checked against the state before it and nothing is kept unless
// the whole batch is appended.
type batch struct {
	r     *runner
	cause string // the cause's event id: every decision's causationId
	state *state.Run
	// events, and the run's conversation as of each, which an intent's
	// inference.complete is hydrated from.
	events        []event.Event
	conversations [][]state.Entry
	// err is an event the executor writes itself refused: a bug here or in
	// the protocol, never the director's.
	err error
}

func (r *runner) newBatch() *batch {
	return &batch{r: r, state: r.st.Clone()}
}

// batchOf is a batch of events already checked.
func (r *runner) batchOf(events ...event.Event) *batch {
	b := r.newBatch()
	for _, e := range events {
		b.add(e)
	}
	return b
}

// decide decides cause, staged after the cause's event (none for started)
// and appends the batch.
func (r *runner) decide(ctx context.Context, cause Cause, causeEvent *event.Event) error {
	b := r.newBatch()
	causeID := r.st.Status.StartedID
	if causeEvent != nil {
		b.add(*causeEvent)
		causeID = causeEvent.ID
	}
	b.decide(cause, causeID)
	return r.commit(ctx, b)
}

// decide stages what the director decides on cause, after the
// director.resolved its hash calls for (§3.1). Nothing is decided once the
// run has ended. A cancel keeps only the decisions it appends and ends the
// run (cancel wins); a batch that ends the run ends with the stops of its
// live sidecars.
func (b *batch) decide(cause Cause, causeID string) {
	if b.state.Ended() {
		return
	}
	b.cause = causeID
	b.resolve()
	switch failure := b.decideOn(cause); {
	case isCancel(cause):
		b.must(event.RunCancelledData{})
	case failure != nil:
		b.must(event.RunFailedData{Error: *failure})
	}
	if b.state.Ended() {
		b.stopSidecars()
	}
}

// decideOn stages the director's commands and returns the failure the run
// ends with, if any; a list it cannot carry out is staged not at all.
func (b *batch) decideOn(cause Cause) *event.Failure {
	d := b.r.director
	if d == nil {
		ref := b.state.Status.DirectorRef
		return &event.Failure{Code: "director-not-found", Message: fmt.Sprintf("no director resolves %s", ref)}
	}
	cmds, err := callDecide(d, b.state, cause)
	if err != nil {
		return &event.Failure{Code: "director-error", Message: fmt.Sprintf(
			"director %s threw deciding on %s: %v", d.Ref(), causeName(cause), err)}
	}
	if isCancel(cause) {
		cmds = appendsOf(cmds)
	}
	return b.apply(cmds)
}

// resolve stages director.resolved when the run is under another hash
// than its director's, or, for a run nothing resolves, under none yet.
func (b *batch) resolve() {
	s := b.state.Status
	hash := ""
	switch {
	case b.r.director != nil:
		hash = b.r.director.Hash()
	case s.DirectorHash != nil:
		hash = *s.DirectorHash
	}
	if s.DirectorHash != nil && *s.DirectorHash == hash {
		return
	}
	b.must(event.DirectorResolvedData{DirectorRef: s.DirectorRef, DirectorHash: hash})
}

// apply stages cmds, or none of them when one cannot be carried out.
func (b *batch) apply(cmds []Command) *event.Failure {
	if err := checkCommands(cmds); err != nil {
		f := failureOf(err)
		return &f
	}
	mark := len(b.events)
	for _, c := range cmds {
		if err := b.command(c); err != nil {
			b.truncate(mark)
			f := failureOf(err)
			return &f
		}
	}
	return nil
}

func (b *batch) command(c Command) error {
	switch c := c.(type) {
	case Append:
		return b.append(c.Decision)
	case Complete:
		return b.stage(event.RunCompletedData{Output: c.Output}, b.cause)
	case Fail:
		return b.stage(event.RunFailedData{Error: c.Error}, b.cause)
	case Issue:
		return b.issue(c)
	}
	return invalidCommands("unknown command %T", c)
}

func (b *batch) append(d event.Data) error {
	if draft, ok := d.(Draft); ok {
		decoded, err := draft.decision()
		if err != nil {
			return invalidCommands("append of %s: %v", draft.Kind(), err)
		}
		d = decoded
	}
	return b.stage(d, b.cause)
}

func (b *batch) issue(c Issue) error {
	input, err := json.Marshal(c.Input)
	if err != nil {
		return invalidCommands("issue of %s.%s: %v", c.Port, c.Op, err)
	}
	id := c.IntentID
	if id == "" {
		id = b.r.x.opts.IDs()
	}
	err = b.stage(event.NewIntent(c.Port, c.Op, id, input), "")
	var f event.Failure
	if errors.As(err, &f) && f.Code == "invalid-commands" {
		// Named as the director wrote it, not by its path in the intent.
		f.Message = fmt.Sprintf("issue of %s.%s: %s", c.Port, c.Op, strings.ReplaceAll(f.Message, "data.input.", "input."))
		return f
	}
	return err
}

// must stages an event the executor writes itself, legal by construction.
func (b *batch) must(d event.Data) {
	if err := b.stage(d, b.cause); err != nil && b.err == nil {
		b.err = fmt.Errorf("the executor's own %s was refused: %w", d.Kind(), err)
	}
}

// stopSidecars ends a batch that ended the run with a stop of each live
// sidecar (§3.1).
func (b *batch) stopSidecars() {
	for _, id := range b.state.LiveSidecars() {
		input, _ := json.Marshal(map[string]string{"sidecarId": id})
		if err := b.stage(event.NewIntent("isolation", "stop", "stop-"+fnv1a64(id), input), ""); err != nil && b.err == nil {
			b.err = fmt.Errorf("the executor's own stop of sidecar %s was refused: %w", id, err)
		}
	}
}

// stage checks an event against the format and the state before it, and
// adds it as the format holds it; a refusal is the event.Failure the run fails with.
func (b *batch) stage(d event.Data, causation string) error {
	e := b.r.newEvent(d, causation)
	e.Seq = b.state.Head + 1
	e, err := b.r.x.opts.Codec.Check(e)
	if err != nil {
		return invalidCommands("%v", err)
	}
	var refusal *transition.Refusal
	if errors.As(transition.Validate(b.state, e), &refusal) {
		return event.Failure{Code: "invalid-transition", Rule: refusal.Rule.ID, Message: refusal.Message}
	}
	b.add(e)
	return nil
}

// add stages an event already checked.
func (b *batch) add(e event.Event) {
	e.Seq = b.state.Head + 1
	b.state.Apply(e)
	b.events = append(b.events, e)
	b.conversations = append(b.conversations, b.state.Conversation)
}

func (b *batch) truncate(n int) {
	b.events, b.conversations = b.events[:n], b.conversations[:n]
	b.state = state.Fold(b.r.st, b.events)
}

// callDecide runs the director, turning a panic into an error: a director
// that throws fails its run, never the executor.
func callDecide(d Director, s *state.Run, c Cause) (cmds []Command, err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("panic: %v", p)
		}
	}()
	return d.Decide(s.Clone(), c)
}

func isCancel(c Cause) bool {
	in, ok := c.(Input)
	return ok && in.Event.Kind == event.KindInputCancel
}

func causeName(c Cause) string {
	switch c := c.(type) {
	case Input:
		return c.Event.Kind
	case Outcome:
		return c.Event.Kind
	}
	return "started"
}

func appendsOf(cmds []Command) []Command {
	var kept []Command
	for _, c := range cmds {
		if _, ok := c.(Append); ok {
			kept = append(kept, c)
		}
	}
	return kept
}

// failureOf reads the event.Failure an error carries.
func failureOf(err error) event.Failure {
	var f event.Failure
	if errors.As(err, &f) {
		return f
	}
	return event.Failure{Message: err.Error()}
}

func fnv1a64(text string) string {
	h := fnv.New64a()
	h.Write([]byte(text))
	return fmt.Sprintf("%016x", h.Sum64())
}
