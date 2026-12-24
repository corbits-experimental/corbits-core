package durable

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"runtime"
	"slices"

	"intx/event"
)

// Flow is what a function, or one branch of it, asks for its steps with. It
// belongs to the function or the branch it was given to.
type Flow struct{ t *task }

// Await begins a step, waits until it settles and gives what it gave. A step
// that failed gives its event.Failure as the error.
//
// Await does not return when its branch is let go, or when the decision is
// over and the function will be run again from the start: the branch stops
// there, as a test does at t.FailNow. Its deferred functions run each time,
// and a step they ask for is never begun.
func Await[T any](f *Flow, s Step) (T, error) {
	var out T
	raw, err := f.t.await(s)
	if err != nil {
		return out, err
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return out, fmt.Errorf("step %s: %w", s.called(), err)
	}
	return out, nil
}

// Do is Await for a step whose output is of no interest.
func Do(f *Flow, s Step) error {
	_, err := f.t.await(s)
	return err
}

// asked is a step the function began, as this replay of it numbers it.
type asked struct {
	id string
	// place is its place among the steps begun.
	place int
	name  string
	// record is what the step asks for, and once it has begun what the log
	// holds of it.
	record record
	task   *task
	// letGo says the function no longer waits for it, and handed that it was
	// told what became of it.
	letGo, handed bool
	raw           json.RawMessage
	err           error
}

// replay is one run of the function from its start. Exactly one goroutine of
// it goes on at a time, and none while the engine does, so that the order
// things are begun in is the same on every run: a task hands control back
// when it waits or ends, to whoever handed it over.
type replay struct {
	// d is the decision it is run in, whose log and code it is held against.
	d       *decision
	root    *task
	current *task
	// fresh are the steps begun, and dropped the recorded ones let go, since
	// the function last waited.
	fresh, dropped []*asked
	begun          []*asked
	byID           map[string]*asked
	// names are the ids taken, and ahead those the first counted of fresh
	// would take, nil until asked for.
	names   *names
	ahead   *names
	counted int
}

// task is the function or a branch of it.
type task struct {
	r *replay
	// parent is the task whose group this is a branch of.
	parent *task
	resume chan struct{}
	yield  chan struct{}
	// ended is the branch that ended while this task waits for its group.
	ended *task
	// place is the branch's place in its group.
	place int
	// waiting is the step the task waits for.
	waiting *asked
	stopped bool
	done    bool
	value   any
	err     error
}

type body func(*Flow) (any, error)

func newReplay(d *decision, f body) *replay {
	r := &replay{d: d, byID: map[string]*asked{}, names: newNames(nil)}
	r.root = r.spawn(nil, f)
	return r
}

func (r *replay) spawn(parent *task, f body) *task {
	t := &task{r: r, parent: parent, resume: make(chan struct{}), yield: make(chan struct{})}
	go t.main(f)
	return t
}

func (t *task) main(f body) {
	<-t.resume
	returned := false
	defer func() {
		v := recover()
		switch {
		case v != nil:
			t.err = fmt.Errorf("panic: %v", v)
		case !returned && !t.stopped:
			t.err = errors.New("the function left its goroutine")
		}
		t.done = true
		t.yield <- struct{}{}
	}()
	t.value, t.err = f(&Flow{t})
	returned = true
}

// goOn hands control to t until it waits or ends.
func (t *task) goOn() {
	before := t.r.current
	t.r.current = t
	t.resume <- struct{}{}
	<-t.yield
	t.r.current = before
}

// pause hands control back until the task is gone on with.
func (t *task) pause() {
	t.yield <- struct{}{}
	<-t.resume
}

// check refuses a task let go any step, and one that is not running.
func (t *task) check() {
	if t.stopped {
		runtime.Goexit()
	}
	if t.r.current != t {
		panic("durable: a Flow was used outside the function or the branch it was given to")
	}
}

func (t *task) await(s Step) (json.RawMessage, error) {
	t.check()
	if s.err != nil {
		return nil, s.err
	}
	a := &asked{name: s.called(), record: s.recorded(t.r.d.director.modules), task: t}
	if err := t.r.refuses(a.record); err != nil {
		return nil, err
	}
	if lack := t.r.d.lacks(a.record); lack != nil && !t.r.isHeld(a) {
		return nil, *lack
	}
	t.r.fresh = append(t.r.fresh, a)
	t.waiting = a
	t.pause()
	t.waiting = nil
	if t.stopped {
		a.letGo = true
		if a.id != "" {
			t.r.dropped = append(t.r.dropped, a)
		} else {
			// Those asked for after it move up.
			t.r.ahead = nil
		}
		runtime.Goexit()
	}
	return a.raw, a.err
}

// refuses says why the undo a step asks for is of none the function may ask
// it of, or is nil. It is judged by what this run of the function did and not
// by the log, so that every run refuses the same.
func (r *replay) refuses(ask record) error {
	id, ok := ask.undoes()
	if !ok {
		return nil
	}
	a := r.byID[id]
	switch {
	case a == nil:
		return fmt.Errorf("no step %s was begun for its undo to be asked for", id)
	case !a.letGo && !a.handed:
		return fmt.Errorf("step %s is still waited for, and only one that is not is undone", id)
	case a.record.Undo == nil || a.record.isUndoing():
		return fmt.Errorf("step %s was begun with no undo", id)
	}
	return nil
}

// isHeld says whether the log holds a step asked for as the one it would be
// were the function to wait here. By the id alone, one refused earlier would
// pass for the next of its name.
func (r *replay) isHeld(a *asked) bool {
	if r.ahead == nil {
		r.ahead, r.counted = newNames(r.names), 0
	}
	for _, one := range r.fresh[r.counted:] {
		if !one.letGo {
			r.ahead.take(one.name)
		}
	}
	r.counted = len(r.fresh)
	id, _ := r.ahead.next(a.name)
	return r.d.holds(id, a.record)
}

// letGo stops a task where it stands, and the branches it waits for first.
func (t *task) letGo() {
	if !t.done {
		t.stopped = true
		t.goOn()
	}
}

// start runs the function to its first wait.
func (r *replay) start() { r.root.goOn() }

// hand gives the function the outcome of a step it waits for and runs it to
// its next wait.
func (r *replay) hand(a *asked, raw json.RawMessage, failure *event.Failure) {
	if a.raw = raw; failure != nil {
		a.err = *failure
	}
	a.handed = true
	t := a.task
	t.goOn()
	for t.done && t.parent != nil {
		t.parent.ended = t
		t = t.parent
		t.goOn()
	}
}

// begins gives each step begun since the function last waited its id, those
// let go meanwhile left out, and lists them in the order begun.
func (r *replay) begins() []*asked {
	var out []*asked
	for _, a := range r.fresh {
		if a.letGo {
			continue
		}
		a.id, a.place = r.names.take(a.name), len(r.begun)
		r.byID[a.id] = a
		r.begun = append(r.begun, a)
		out = append(out, a)
	}
	r.fresh, r.ahead = nil, nil
	return out
}

// letsGo lists the steps the function let go since it last waited, in the
// order begun.
func (r *replay) letsGo() []*asked {
	out := r.dropped
	r.dropped = nil
	slices.SortFunc(out, func(a, b *asked) int { return cmp.Compare(a.place, b.place) })
	return out
}

// waits says whether the function waits for the step of an id.
func (r *replay) waits(id string) bool {
	a := r.byID[id]
	return a != nil && !a.letGo && a.task.waiting == a
}

// end stops every goroutine of the replay.
func (r *replay) end() { r.root.letGo() }
