package executor

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"strings"

	"intx/event"
	"intx/module"
	"intx/payload"
	"intx/state"
	"intx/transition"
)

// batch stages the events of one cause over a copy of the run's state, so
// each is checked against the state before it and nothing is kept unless
// the whole batch is appended.
type batch struct {
	r      *runner
	state  *module.States
	staged []staged
	// err is an event the executor writes itself refused: a bug here or in
	// the protocol, never the director's.
	err error
}

// staged is an event as the log is to store it, as the run's state folded
// it, its spilled values in place, and the run's conversation after it,
// which an intent's inference.complete is hydrated from.
type staged struct {
	stored, event event.Event
	conversation  []state.Entry
}

// draft is an event before its envelope. An input is stored as it was
// pulled, stored and blobs; anything else is stored as data.
type draft struct {
	data      event.Data
	causation string
	stored    event.Data
	blobs     []event.BlobEntry
}

// rejected is an event the format or the transition rules refuse. Code is
// empty for one the format does.
type rejected struct{ code, rule, message string }

// failure is the refusal under the code its writer gives a malformed event.
func (r *rejected) failure(malformed string) event.Failure {
	return event.Failure{Code: cmp.Or(r.code, malformed), Rule: r.rule, Message: r.message}
}

func (r *runner) newBatch() *batch { return &batch{r: r, state: r.st.Clone()} }

// stage checks an event against the format, its size and the state before
// it, and adds it as the format holds it.
func (b *batch) stage(d draft) (event.Event, *rejected) {
	e := b.r.newEvent(d.data, d.causation)
	if d.stored == nil {
		d.stored = d.data
	}
	stored := e
	stored.Data, stored.Blobs = d.stored, d.blobs
	stored.Blobs = listed(stored)
	e.Seq, e.Blobs = b.state.Head+1, stored.Blobs
	e, err := b.r.x.opts.Codec.Check(e)
	if err != nil {
		return e, &rejected{message: err.Error()}
	}
	if d.blobs == nil {
		stored = e
		stored.Seq = 0
	}
	var over *int
	if b.r.x.opts.Ports.Blobs != nil {
		over = new(int)
	}
	if large := payload.TooLarge(payload.Of(e), over, 0); large != "" {
		return e, &rejected{code: "too-large", message: large}
	}
	var refusal *transition.Refusal
	if errors.As(transition.Validate(b.state.Run, e), &refusal) {
		return e, &rejected{"invalid-transition", refusal.Rule.ID, refusal.Message}
	}
	b.state.Apply(b.r.modules, e)
	b.staged = append(b.staged, staged{stored, e, b.state.Conversation})
	return e, nil
}

// must stages an event the executor writes itself, legal by construction.
func (b *batch) must(d event.Data, causation string) event.Event {
	e, why := b.stage(draft{data: d, causation: causation})
	if why != nil && b.err == nil {
		b.err = fmt.Errorf("the executor's own %s was refused: %s", d.Kind(), why.message)
	}
	return e
}

func (b *batch) truncate(n int) {
	b.staged = b.staged[:n]
	b.state = b.r.st.Clone()
	for _, s := range b.staged {
		b.state.Apply(b.r.modules, s.event)
	}
}

// decide stages what the director decides on cause, after the
// director.resolved its hash calls for (§3.1). Nothing is decided once the
// run has ended. A cancel keeps only the decisions it appends and ends the
// run (cancel wins); a batch that ends the run ends with the stops of its
// live sidecars. causeID is the cause's event, every decision's causationId.
func (b *batch) decide(cause Cause, causeID string) {
	if b.state.Ended() {
		return
	}
	b.resolve(causeID)
	switch failure := b.decideOn(cause, causeID); {
	case failure != nil && b.r.director == nil, failure != nil && !isCancel(cause):
		b.must(event.RunFailedData{Error: *failure}, causeID)
	case isCancel(cause):
		b.must(event.RunCancelledData{}, causeID)
	}
	if b.state.Ended() {
		b.stopSidecars()
	}
}

// decideOn stages the director's commands and returns the failure the run
// ends with, if any; a list it cannot carry out is staged not at all.
func (b *batch) decideOn(cause Cause, causeID string) *event.Failure {
	d := b.r.director
	if d == nil {
		ref := b.state.Status.DirectorRef
		return &event.Failure{Code: "director-not-found", Message: fmt.Sprintf("no director resolves %s", ref)}
	}
	cmds, err := safely(func() ([]Command, error) {
		if m, ok := d.(ModuleReader); ok {
			return m.DecideWith(b.state.Clone(), cause)
		}
		return d.Decide(b.state.Run.Clone(), cause)
	})
	if err != nil {
		return &event.Failure{Code: "director-error", Message: fmt.Sprintf(
			"director %s threw deciding %s: %v", d.Ref(), causeName(cause), err)}
	}
	if isCancel(cause) {
		cmds = appendsOf(cmds)
	}
	return b.apply(cmds, causeID)
}

// resolve stages director.resolved when the run is under another hash
// than its director's, or, for a run nothing resolves, under none yet.
func (b *batch) resolve(causeID string) {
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
	b.must(event.DirectorResolvedData{DirectorRef: s.DirectorRef, DirectorHash: hash, Modules: module.Refs(b.r.modules)}, causeID)
}

// apply stages cmds, or none of them when one cannot be carried out.
func (b *batch) apply(cmds []Command, causeID string) *event.Failure {
	if err := CheckCommands(cmds, b.r.modules); err != nil {
		return new(failureOf(err))
	}
	mark := len(b.staged)
	for _, c := range cmds {
		data, err := EventData(c, b.r.x.opts.IDs)
		var f event.Failure
		if err != nil {
			f = failureOf(err)
		} else {
			cause := causeID
			if event.Classify(data.Kind()).Class == event.ClassIntent {
				cause = ""
			}
			_, why := b.stage(draft{data: data, causation: cause})
			if why == nil {
				continue
			}
			if issue, ok := c.(Issue); ok && why.code == "" {
				// Named as the director wrote it, not by its path in the intent.
				why.message = fmt.Sprintf("issue of %s.%s: %s", issue.Port, issue.Op, strings.ReplaceAll(why.message, "data.input.", "input."))
			}
			f = why.failure("invalid-commands")
		}
		b.truncate(mark)
		return &f
	}
	return nil
}

// EventData is the data of the event a command asks for. An intent whose
// command names no id is given one by mint.
func EventData(c Command, mint func() string) (event.Data, error) {
	intentID := func(given string) string {
		if given == "" {
			return mint()
		}
		return given
	}
	switch c := c.(type) {
	case Append:
		d, ok := c.Decision.(Draft)
		if !ok {
			return c.Decision, nil
		}
		decoded, err := d.decision()
		if err != nil {
			return nil, invalidCommands("append of %s: %v", d.Kind(), err)
		}
		return decoded, nil
	case Complete:
		return event.RunCompletedData{Output: c.Output}, nil
	case Fail:
		return event.RunFailedData{Error: c.Error}, nil
	case Issue:
		input, err := json.Marshal(c.Input)
		if err != nil {
			return nil, invalidCommands("issue of %s.%s: %v", c.Port, c.Op, err)
		}
		return event.NewIntent(c.Port, c.Op, intentID(c.IntentID), input), nil
	case Module:
		data := map[string]any{"data": c.Data}
		if event.Classify(c.Kind).Class == event.ClassIntent {
			data = map[string]any{"intentId": intentID(c.IntentID), "input": c.Data}
			if c.Key != "" {
				data["key"] = c.Key
			}
		}
		raw, err := json.Marshal(data)
		if err != nil {
			return nil, invalidCommands("%s: %v", c.Kind, err)
		}
		return event.DecodeData(c.Kind, raw)
	}
	return nil, invalidCommands("unknown command %T", c)
}

// stopSidecars ends a batch that ended the run with a stop of each live
// sidecar (§3.1).
func (b *batch) stopSidecars() {
	for _, id := range b.state.LiveSidecars() {
		input, _ := json.Marshal(map[string]string{"sidecarId": id})
		b.must(event.NewIntent("isolation", "stop", "stop-"+fnv1a64(id), input), "")
	}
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
