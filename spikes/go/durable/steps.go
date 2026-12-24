package durable

import (
	"cmp"
	"maps"
	"slices"
	"strings"

	"intx/event"
	"intx/state"
)

// begun is a step as the log holds it.
type begun struct {
	state.Step
	record record
	// own says that the function began it and its record can be read.
	own bool
	// unread says that the record is absent or cannot be read. The step is
	// then booked as one that asks for nothing.
	unread bool
	// early says that the step waits for its turn to take an answer that was
	// there when it began.
	early bool
}

// isErased says whether what the step gave is there no more: a ref is never
// the empty text but where its value was erased.
func (b *begun) isErased() bool {
	return b.Phase == state.PhaseCompleted && b.Output != nil && b.Output.Ref == ""
}

// open says whether the step has yet to settle.
func (b *begun) open() bool { return !b.Settled() }

func (b *begun) running() bool { return b.Phase == state.PhaseRunning }

// handed says whether the step settled in a way its function is told of: one
// let go is not.
func (b *begun) handed() bool {
	return b.Phase == state.PhaseCompleted || b.Phase == state.PhaseFailed
}

// steps are a run's steps by what a decision asks of them. They are read from
// its state once and kept with it as the decision writes, since a decision
// that went through them all for each it writes would be quadratic in them.
type steps struct {
	run  *state.Run
	byID map[string]*begun
	// own are the steps the function began, in that order.
	own []*begun
	// others are the undos of steps that cannot be read, with a stop, and
	// unread the steps that cannot be themselves, each by id.
	others, unread []*begun
	// settled are those of own the function is told of, in the order settled.
	settled []*begun
	// undoing are those of own that await an undo, by that undo's id.
	undoing map[string][]*begun
	// taken are the inputs steps took.
	taken map[string]bool
	// calls are the ids of the calls in flight.
	calls map[string]bool
}

func stepsOf(run *state.Run) *steps {
	s := &steps{
		run: run, byID: make(map[string]*begun, len(run.Steps)),
		undoing: map[string][]*begun{}, taken: map[string]bool{}, calls: map[string]bool{},
	}
	for _, e := range run.InFlight {
		s.calls[e.Data.(event.IntentData).IntentID] = true
	}
	all := make([]*begun, 0, len(run.Steps))
	for _, st := range run.Steps {
		all = append(all, s.read(st))
	}
	// n is the order begun, but for the steps that are not the function's.
	slices.SortFunc(all, func(a, b *begun) int {
		return cmp.Or(cmp.Compare(a.record.N, b.record.N), cmp.Compare(a.StepID, b.StepID))
	})
	for _, b := range all {
		s.place(b)
		if b.own && b.handed() {
			s.settled = append(s.settled, b)
		}
	}
	for _, b := range all {
		of, isUndo := strings.CutPrefix(b.StepID, undoPrefix)
		switch {
		case b.unread:
			s.unread = append(s.unread, b)
		case !b.own && (!isUndo || s.byID[of] == nil || !s.byID[of].own):
			s.others = append(s.others, b)
		}
	}
	for _, list := range [][]*begun{s.others, s.unread} {
		slices.SortFunc(list, func(a, b *begun) int { return cmp.Compare(a.StepID, b.StepID) })
	}
	slices.SortFunc(s.settled, func(a, b *begun) int { return cmp.Compare(a.SettledSeq, b.SettledSeq) })
	return s
}

func (s *steps) read(st state.Step) *begun {
	r, ok := recordOf(st)
	if st.InputID != "" {
		s.taken[st.InputID] = true
	}
	return &begun{Step: st, record: r, own: ok && isOwn(st.StepID), unread: !ok}
}

func (s *steps) place(b *begun) {
	s.byID[b.StepID] = b
	if !b.own {
		return
	}
	s.own = append(s.own, b)
	if of, ok := b.record.undoes(); ok {
		s.undoing[undoID(of)] = append(s.undoing[undoID(of)], b)
	}
}

// follow keeps the steps with their state after an event of the decision.
func (s *steps) follow(data event.Data) {
	id := ""
	switch d := data.(type) {
	case event.IntentData:
		s.calls[d.IntentID] = true
		return
	case event.StepStartedData:
		id = d.StepID
	case event.StepCompletedData:
		id = d.StepID
	case event.StepFailedData:
		id = d.StepID
	case event.StepAttemptScheduledData:
		id = d.StepID
	case event.CancelPropagatedData:
		id = d.StepID
	default:
		return
	}
	b := s.byID[id]
	if b == nil {
		s.place(s.read(s.run.Steps[id]))
		return
	}
	was := b.handed()
	b.Step = s.run.Steps[id]
	if b.InputID != "" {
		s.taken[b.InputID] = true
	}
	switch {
	case !b.own || was == b.handed():
	case was:
		// It failed just now and is tried again: the function is told nothing.
		s.settled = s.settled[:len(s.settled)-1]
	default:
		s.settled = append(s.settled, b)
	}
}

// undoOf is the step that undoes one of the function's own, or nil until it
// has begun.
func (s *steps) undoOf(id string) *begun { return s.byID[undoID(id)] }

// undos are the undos begun of the function's steps that can be read, that of
// the step begun last first.
func (s *steps) undos() []*begun {
	var undos []*begun
	for _, b := range slices.Backward(s.own) {
		if undo := s.undoOf(b.StepID); undo != nil && !undo.unread {
			undos = append(undos, undo)
		}
	}
	return undos
}

// notUndone is the first by id of the undos begun that did not complete, or
// nil. That one was begun says that it was owed, though the doubt or the
// record that said so cannot be read.
func (s *steps) notUndone() *begun {
	var first *begun
	for id, b := range s.byID {
		if isUndo(id) && b.Phase != state.PhaseCompleted && (first == nil || id < first.StepID) {
			first = b
		}
	}
	return first
}

// inOrder are the steps that can be read: the function's in the order begun
// and then the undos.
func (s *steps) inOrder() []*begun { return slices.Concat(s.own, s.undos(), s.others) }

// all are those and then the unread: what is booked, let go or cancelled is
// one of these.
func (s *steps) all() []*begun { return append(s.inOrder(), s.unread...) }

// lost is the first by id of the steps a function cannot be held against, or
// nil: one that cannot be read, or one of its own whose output is gone.
func (s *steps) lost() *begun {
	var lost *begun
	if len(s.unread) > 0 {
		lost = s.unread[0]
	}
	for _, b := range s.own {
		if b.isErased() && (lost == nil || b.StepID < lost.StepID) {
			lost = b
		}
	}
	return lost
}

// lastSettled is the last of the function's steps to settle other than by
// being let go, which may be one whose record can no longer be read, or nil.
func (s *steps) lastSettled() *begun {
	var last *begun
	if n := len(s.settled); n > 0 {
		last = s.settled[n-1]
	}
	for _, b := range s.unread {
		if b.handed() && isOwn(b.StepID) && (last == nil || b.SettledSeq > last.SettledSeq) {
			last = b
		}
	}
	return last
}

// isUndo says whether an id is an undo's: no step of the function's has such
// an id.
func isUndo(id string) bool { return strings.HasPrefix(id, undoPrefix) }

// inFlight says whether a call of any attempt of the step has no outcome
// yet, or a child of one has not ended.
func (s *steps) inFlight(b *begun) bool {
	for k := 1; k <= b.Attempt; k++ {
		if s.calls[callID(b.StepID, k)] {
			return true
		}
		if b.record.Child == nil && !b.unread {
			continue
		}
		if c, ok := s.run.Children[childRunID(s.run.Status.RunID, b.StepID, k)]; ok && c.Status == "" {
			return true
		}
	}
	return false
}

// stopping is the child of a step that was asked to stop by a stop of its
// own, and has not ended; ok is false where there is none.
func (s *steps) stopping(b *begun) (childID string, ok bool) {
	if b.record.Child == nil && !b.unread {
		return "", false
	}
	id := childRunID(s.run.Status.RunID, b.StepID, b.Attempt)
	c, ok := s.run.Children[id]
	return id, ok && c.Status == "" && c.CancelInput != nil
}

// owed says whether a step is owed its undo: it completed, was ever in doubt
// or, having something to undo from its start, was let go. completed says
// whether completing counts, and ended whether a step still open counts as
// let go.
func (l ledger) owed(b *begun, completed, ended bool) bool {
	if b.record.Undo == nil || b.record.isUndoing() {
		return false
	}
	switch {
	case l.isDoubted(b.StepID):
		return true
	case b.Phase == state.PhaseCompleted:
		return completed
	case b.Phase == state.PhaseCancelled || ended && b.open():
		return b.record.acts()
	}
	return false
}

// set is m with a key set, m itself unchanged: the states folded before
// hold it.
func set[V any](m map[string]V, key string, value V) map[string]V {
	out := maps.Clone(m)
	if out == nil {
		out = map[string]V{}
	}
	out[key] = value
	return out
}
