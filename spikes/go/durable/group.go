package durable

import (
	"runtime"

	"intx/event"
)

// All runs branches side by side and gives what they gave, in the order
// named. The first to fail fails the group, and the others are let go.
func All[T any](f *Flow, branches ...func(*Flow) (T, error)) ([]T, error) {
	return AtMost(f, len(branches), branches...)
}

// AtMost is All with no more than most branches under way.
func AtMost[T any](f *Flow, most int, branches ...func(*Flow) (T, error)) ([]T, error) {
	out := make([]T, len(branches))
	bodies := make([]body, len(branches))
	for i, branch := range branches {
		bodies[i] = func(f *Flow) (any, error) {
			value, err := branch(f)
			out[i] = value
			return nil, err
		}
	}
	if failed := f.t.group(bodies, max(1, most), func(t *task) bool { return t.err != nil }); failed != nil {
		return nil, failed.err
	}
	return out, nil
}

// Each is AtMost for one branch per item.
func Each[In, Out any](f *Flow, items []In, most int, do func(*Flow, In) (Out, error)) ([]Out, error) {
	branches := make([]func(*Flow) (Out, error), len(items))
	for i, item := range items {
		branches[i] = func(f *Flow) (Out, error) { return do(f, item) }
	}
	return AtMost(f, most, branches...)
}

// Racer is a named branch of a race.
type Racer[T any] struct {
	Name string
	Do   func(*Flow) (T, error)
}

// Won is which racer of a race ended first, and what it gave.
type Won[T any] struct {
	Winner string
	Value  T
}

// Race runs racers side by side. The first to end, failed or not, settles
// the race, and the others are let go.
func Race[T any](f *Flow, racers ...Racer[T]) (Won[T], error) {
	won := make([]Won[T], len(racers))
	bodies := make([]body, len(racers))
	for i, racer := range racers {
		bodies[i] = func(f *Flow) (any, error) {
			value, err := racer.Do(f)
			won[i] = Won[T]{racer.Name, value}
			return i, err
		}
	}
	first := f.t.group(bodies, len(racers), func(*task) bool { return true })
	switch {
	case first == nil:
		// It would wait for ever, with no step to wait for.
		return Won[T]{}, event.Failure{Code: "not-a-step", Message: "a race of no racers waits for no step"}
	case first.err != nil:
		return Won[T]{}, first.err
	}
	return won[first.value.(int)], nil
}

// group runs branches, at most most at a time, until one that settles says so
// ends, and answers it with the others let go; nil when all ended and none
// did. Branches begin in the order named, each run to its next wait.
func (t *task) group(branches []body, most int, settles func(*task) bool) *task {
	t.check()
	// began are the branches begun, nil for one that ended: a group that went
	// through those left at each end would be quadratic in them.
	began, under := make([]*task, 0, len(branches)), 0
	defer func() {
		for _, b := range began {
			if b != nil {
				b.letGo()
			}
		}
	}()
	for {
		for len(began) < len(branches) && under < most {
			b := t.r.spawn(t, branches[len(began)])
			b.place = len(began)
			if b.goOn(); b.done {
				began = append(began, nil)
				if settles(b) {
					return b
				}
				continue
			}
			began = append(began, b)
			under++
		}
		if under == 0 {
			return nil
		}
		t.pause()
		if t.stopped {
			runtime.Goexit()
		}
		b := t.ended
		began[b.place] = nil
		under--
		if settles(b) {
			return b
		}
	}
}
