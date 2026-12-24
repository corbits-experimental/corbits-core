package durable

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"time"

	"intx/event"
	"intx/module"
	"intx/schema"
)

// Step is something a function asks for and waits on: a call, a person's
// answer, a time. It is a value; each method answers a copy with one choice
// more. One with no Retry is tried once, and one with no Within has no limit.
type Step struct {
	name   *string
	record record
	// idempotent is what the author said of doing the step twice, if anything.
	idempotent *bool
	// err is why the step cannot be asked for, given where it is awaited.
	err error
}

// Call runs a tool with arguments that encode as a JSON object, and gives
// what it answers. Arguments of any step nest no deeper than 32 lists and
// objects.
func Call(tool string, with any) Step {
	raw, err := argument(with)
	return stepOf(asks{Call: &callAsk{tool, raw}}, err)
}

// stepOf is a step that asks for something. err is what was wrong with its
// arguments before they could be asked with.
func stepOf(a asks, err error) Step {
	if err == nil {
		err = a.refused()
	}
	return Step{record: record{asks: a}, err: err}
}

// refused says why no step may ask for this, or is nil. A record that asks
// for it was written by no engine, and cannot be read.
func (a asks) refused() error {
	var sent json.RawMessage
	switch with := a.with(); {
	case a.Call != nil && !isObject(a.Call.With):
		return fmt.Errorf("the arguments of tool %s are no JSON object", a.Call.Tool)
	case with != nil:
		sent = *with
	case a.Gate != nil:
		sent = a.Gate.Request
	case a.Signal != nil && (a.Signal.Name == event.KindInputMessage || event.AwaitsInput(a.Signal.Name)):
		return fmt.Errorf("%q is the kind of an input, and no name of a signal", a.Signal.Name)
	case a.Input != nil && (!event.AwaitsInput(a.Input.Kind) || a.Input.Kind == stopKind):
		return fmt.Errorf("%q is no kind of module input a step can wait for", a.Input.Kind)
	case a.Until != nil:
		if _, err := event.ParseTime(a.Until.At); err != nil || !isoTime.MatchString(a.Until.At) {
			return fmt.Errorf("%q is no time of the form 2026-11-24T10:00:00.000Z", a.Until.At)
		}
	}
	if n := depth(sent); n > deepest {
		return fmt.Errorf("a step's argument nests %d deep, and %d is the most", n, deepest)
	}
	return nil
}

// Op calls an op of a module the function carries. It is Idempotent where the
// module says the op is.
func Op(module, op string, with any) Step {
	raw, err := argument(with)
	return stepOf(asks{Op: &opAsk{module, op, raw}}, err)
}

// Child runs a director as a child run and gives its output. A director
// that is not to be named by hash has "" for it.
func Child(director, hash string, with any) Step {
	raw, err := argument(with)
	return stepOf(asks{Child: &childAsk{director, hash, raw}}, err)
}

// Prompt asks a model once, with no tools, and gives the text it answers. It
// fails with the code refused where the model declines. It is Idempotent: to
// ask twice costs tokens and does nothing else.
func Prompt(source event.InferenceSourceRef, instructions, about string) Step {
	return stepOf(asks{Prompt: &promptAsk{source, instructions, about}}, nil)
}

// Approval asks a person to approve or deny what request shows them, and
// gives their Answer, a denial too. A nil request shows nothing.
func Approval(request any) Step { return gate("approval", request) }

// Question asks a person for content and gives their Answer.
func Question(request any) Step { return gate("answer", request) }

// Answer is a person's answer at a gate.
type Answer = event.GateAnswer

func gate(kind string, request any) Step {
	g := &gateAsk{Type: kind}
	var err error
	if request != nil {
		g.Request, err = argument(request)
	}
	return stepOf(asks{Gate: g}, err)
}

// Signal waits for a signal that has no correlation id, and gives its
// payload. It may not have the name a Message or an Input is awaited by.
func Signal(name string) Step { return stepOf(asks{Signal: &signalAsk{Name: name}}, nil) }

// SignalOf waits for the signal of a correlation id.
func SignalOf(name, of string) Step {
	return stepOf(asks{Signal: &signalAsk{Name: name, Of: &of}}, nil)
}

// Message waits for a message to the run and gives its content, or the
// payload of one that has none.
func Message() Step { return stepOf(asks{Message: &struct{}{}}, nil) }

// Input waits for an input of a module, by its kind (input.payments:receipt),
// and gives its data. A run's own stop is no input a step can wait for.
func Input(kind string) Step { return stepOf(asks{Input: &inputAsk{kind}}, nil) }

// Undo takes back a step the function no longer waits for: one that settled,
// or a branch let go. It waits until the undo the step was given is made, and
// gives what that gives, or null where nothing is owed. The step is named by
// its id, which is its name wherever that can be one (StepID). An undo is made
// once: a function that fails later does not make it again.
func Undo(step string) Step {
	return Step{record: record{Undo: &undoRecord{Step: &step}}}
}

// longest is what a step may wait for: a hundred years of 365 days. A limit
// that hung on the clock would refuse at a replay what it took at first.
const longest = 100 * 365 * day

// Sleep waits so long, in whole milliseconds, and gives nothing.
func Sleep(d time.Duration) Step {
	s := stepOf(asks{Sleep: &sleepAsk{d.Milliseconds()}}, nil)
	if !isWait(d, longest) {
		return s.refuse(fmt.Errorf("a step cannot sleep for %v: it takes whole milliseconds, up to a hundred years", d))
	}
	return s
}

// Until waits for a time and gives nothing.
func Until(at time.Time) Step { return UntilText(event.FormatTime(at)) }

// isoTime is how the log spells a time.
var isoTime = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$`)

// UntilText is Until for a time that came as text, in UTC as RFC 3339 has it
// (2026-11-24T10:00:00Z). The log keeps it as it is written.
func UntilText(at string) Step { return stepOf(asks{Until: &untilAsk{at}}, nil) }

// isWait says whether a length of time is whole milliseconds and no longer
// than most.
func isWait(d, most time.Duration) bool { return d >= 0 && d <= most && d%time.Millisecond == 0 }

// Now gives the time. A function has no other clock: what it reads has to
// be the same when it is run again.
func Now() Step { return stepOf(asks{Now: &struct{}{}}, nil) }

// Named names the step. The name is its id in the log, and has to stay when
// the function's code changes. A step with none is named for what it asks.
func (s Step) Named(name string) Step {
	s.name = &name
	return s
}

// Retry is how often a step is tried and how long it waits between.
type Retry struct {
	// Attempts counts the first too.
	Attempts int
	// Backoff is the wait before the second attempt, doubled before each
	// after it.
	Backoff time.Duration
	// MaxBackoff is as long as the doubling goes, a day where nil. A failure
	// that says when to come back is still waited for as long as it says.
	MaxBackoff *time.Duration
	// Only are the codes tried again, all of them when empty.
	Only []string
	// Unless are codes never tried again.
	Unless []string
}

// mostAttempts is how often a step may be tried.
const mostAttempts = 1000

// Retry has a failed attempt followed by others: 1000 at most, a day apart at
// most. One that may have had its effect, since it timed out, was interrupted
// or lost its port, is tried again only where the step is Idempotent.
func (s Step) Retry(r Retry) Step {
	if r.Attempts < 1 || r.Attempts > mostAttempts {
		return s.refuse(fmt.Errorf("a step is tried from 1 to %d times, not %d", mostAttempts, r.Attempts))
	}
	s.record.Retry = &retry{Attempts: r.Attempts, BackoffMs: r.Backoff.Milliseconds(), Only: r.Only, Unless: r.Unless}
	waits := []time.Duration{r.Backoff}
	if r.MaxBackoff != nil {
		s.record.Retry.MaxBackoffMs = new(r.MaxBackoff.Milliseconds())
		waits = append(waits, *r.MaxBackoff)
	}
	for _, d := range waits {
		if !isWait(d, day) {
			return s.refuse(fmt.Errorf("a retry cannot wait for %v: it takes whole milliseconds, up to a day", d))
		}
	}
	return s
}

// Within bounds each attempt, which fails with the code timeout after it.
func (s Step) Within(d time.Duration) Step {
	if d == 0 || !isWait(d, longest) {
		return s.refuse(fmt.Errorf("a step cannot be bounded by %v: it takes whole milliseconds, from one to a hundred years", d))
	}
	s.record.TimeoutMs = d.Milliseconds()
	return s
}

// Idempotent says the step may be done twice, so that its Retry tries it
// again where nobody can tell whether it was done. A Call and a Child are not
// unless they say so.
func (s Step) Idempotent() Step { return s.twice(true) }

// NotIdempotent says the step may not be done twice, for a Prompt or an Op
// that otherwise may.
func (s Step) NotIdempotent() Step { return s.twice(false) }

func (s Step) twice(may bool) Step {
	s.idempotent = &may
	return s
}

// recorded is the step's record, with what its author left to the kind of it.
func (s Step) recorded(modules []*module.Module) record {
	r := s.record
	switch {
	case s.idempotent != nil:
		r.Idempotent = *s.idempotent
	case r.Op != nil:
		if m := module.Named(modules, r.Op.Module); m != nil {
			r.Idempotent = m.Ops[r.Op.Op].Idempotent
		}
	default:
		r.Idempotent = r.Prompt != nil
	}
	return r
}

// UndoneBy gives the step that takes this one's effect back, a Call, an Op
// or a Child, run when the function fails or is stopped, or asks for it with
// Undo. It may be made twice, so it is idempotent whether or not it says so,
// and with no Retry of its own it is tried ten times, from a second apart.
func (s Step) UndoneBy(undo Step) Step { return s.undoneBy(undo, nil) }

// UndoneByTelling is UndoneBy for an undo that is told what the step gave,
// as key of its arguments, the very value the log holds of it. Where that is not known the key is left out, and
// the undo has to find the effect by an argument of its own.
func (s Step) UndoneByTelling(key string, undo Step) Step { return s.undoneBy(undo, &key) }

func (s Step) undoneBy(undo Step, outputAs *string) Step {
	switch {
	case undo.err != nil:
		return s.refuse(undo.err)
	case undo.record.with() == nil:
		return s.refuse(errors.New("only a call, an op or a child undoes a step"))
	case undo.record.Undo != nil, s.record.isUndoing():
		return s.refuse(errors.New("an undo is not itself undone"))
	}
	if undo.record.Retry == nil {
		undo.record.Retry = &retry{Attempts: 10, BackoffMs: 1000}
	}
	undo.record.Idempotent = true
	s.record.Undo = &undoRecord{record: undo.record, OutputAs: outputAs}
	if err := s.record.Undo.refused(); err != nil {
		return s.refuse(err)
	}
	return s
}

// refused says why an undo cannot be told the output as it asks, or is nil.
func (u *undoRecord) refused() error {
	if u.OutputAs == nil {
		return nil
	}
	held, ok := objectOf(*u.with())
	_, taken := held[*u.OutputAs]
	switch {
	case *u.OutputAs == "":
		return errors.New("an undo is told the output under a name")
	case !ok:
		return fmt.Errorf("an undo told the output as %q takes a JSON object", *u.OutputAs)
	case taken:
		return fmt.Errorf("an undo told the output as %q has that argument already", *u.OutputAs)
	}
	return nil
}

func (s Step) refuse(err error) Step {
	if s.err == nil {
		s.err = err
	}
	return s
}

// called is the name the step goes by.
func (s Step) called() string {
	r := s.record
	switch {
	case s.name != nil:
		return *s.name
	case r.Call != nil:
		return r.Call.Tool
	case r.Op != nil:
		return r.Op.Op
	case r.Child != nil:
		return r.Child.Director
	case r.Signal != nil:
		return r.Signal.Name
	case r.Prompt != nil:
		return "prompt"
	case r.Gate != nil:
		return "gate"
	case r.Message != nil:
		return "message"
	case r.Input != nil:
		return "input"
	case r.Now != nil:
		return "now"
	case r.isUndoing():
		return "undoing-" + *r.Undo.Step
	}
	return "sleep"
}

func argument(v any) (json.RawMessage, error) {
	raw, err := json.Marshal(v)
	if err == nil {
		raw, err = schema.Doubles(raw)
	}
	if err != nil {
		return nil, fmt.Errorf("a step's argument: %w", err)
	}
	return raw, nil
}

// deepest is how many lists and objects a value a step sends may nest.
const deepest = 32

// depth is how deep the lists and objects of a JSON value nest, an empty one
// being 1.
func depth(raw json.RawMessage) int {
	most, now, quoted := 0, 0, false
	for i := 0; i < len(raw); i++ {
		switch c := raw[i]; {
		case quoted && c == '\\':
			i++
		case c == '"':
			quoted = !quoted
		case quoted:
		case c == '[' || c == '{':
			now++
			most = max(most, now)
		case c == ']' || c == '}':
			now--
		}
	}
	return most
}

func isObject(raw json.RawMessage) bool { return len(raw) > 0 && raw[0] == '{' }

const day = 24 * time.Hour

// again says whether a failed attempt is followed by another. isDoubted says
// that it may have had its effect.
func (r record) again(attempt int, f event.Failure, isDoubted bool) bool {
	p := r.Retry
	switch {
	case p == nil, attempt >= p.Attempts, slices.Contains(p.Unless, f.Code):
		return false
	case p.Only != nil && !slices.Contains(p.Only, f.Code):
		return false
	case isDoubted:
		return r.Idempotent
	}
	return f.Retryable == nil || *f.Retryable
}

// doubts says whether an attempt that failed so may have had its effect.
func (r record) doubts(f event.Failure) bool { return r.acts() && inDoubt[f.Code] }

// waited says for how long an attempt was waited for, where that can be read.
func (r record) waited() string {
	if r.TimeoutMs == 0 {
		return "no answer in time"
	}
	return fmt.Sprintf("no answer in %d ms", r.TimeoutMs)
}

// wait is how long attempt next, from 2, waits after a failure.
func (r record) wait(next int, f event.Failure) time.Duration {
	ms := math.Ldexp(float64(r.Retry.BackoffMs), next-2)
	if most := r.Retry.MaxBackoffMs; most != nil {
		ms = min(ms, float64(*most))
	}
	if f.RetryAfterMs != nil {
		// A time holds whole milliseconds, and no less than was asked.
		ms = max(ms, math.Ceil(*f.RetryAfterMs))
	}
	return time.Duration(min(ms, float64(day.Milliseconds()))) * time.Millisecond
}
