package scenario

import (
	"intx/event"
	"intx/executor"
	"intx/port"
	"intx/state"
)

// ledger is the log as the store has answered for it, to catch an executor
// that acts on what is not in it yet.
type ledger struct {
	w        *world
	starting bool
	st       *state.Run
	stored   map[string]bool
	intents  map[string]int64
	fenced   map[int64]bool
	granted  map[string]int64
	pushed   map[string]event.Input
	inputs   map[string]bool // taken as themselves or refused
}

func newLedger(w *world) *ledger {
	return &ledger{
		w: w, starting: true, st: state.New(), stored: map[string]bool{}, intents: map[string]int64{},
		fenced: map[int64]bool{}, granted: map[string]int64{}, pushed: map[string]event.Input{}, inputs: map[string]bool{},
	}
}

// Each of these is called with the world's lock held.

func (l *ledger) appending(req port.AppendRequest) {
	if !l.starting && len(req.Events) > 0 && !l.fenced[req.Lease] {
		l.w.wrong("an append of %d under lease %d before its fence was answered ok [scenario.call.unfenced][exec.order.fence-first]", len(req.Events), req.Lease)
	}
}

func (l *ledger) appended(req port.AppendRequest, head int64) {
	l.fenced[req.Lease] = true
	for i, e := range req.Events {
		e.Seq = head - int64(len(req.Events)) + int64(i) + 1
		l.stored[e.ID] = true
		if d, ok := e.Data.(event.IntentData); ok {
			l.intents[d.IntentID] = e.Seq
		}
		if d, ok := e.Data.(event.Input); ok {
			l.inputs[d.ID()] = true
		}
		l.st.Apply(e)
	}
}

func (l *ledger) calling(executorID, intentID, made string) {
	if _, held := l.intents[intentID]; !held {
		l.w.wrong("%s before its intent's append was answered ok [scenario.call.unlogged][intent.order]", made)
	}
	if lease, ok := l.granted[executorID]; !ok || !l.fenced[lease] {
		l.w.wrong("%s before its fence was answered ok [scenario.call.unfenced][exec.order.fence-first]", made)
	}
}

func (l *ledger) deciding(cause executor.Cause, n int) {
	id := ""
	switch c := cause.(type) {
	case executor.Input:
		id = c.Event.ID
	case executor.Outcome:
		id = c.Event.ID
	}
	if l.stored[id] {
		l.w.wrong("decide %d on %s, a cause the log already holds [scenario.decision.stored-cause][log.append.cause-batch]", n, id)
	}
}

func (l *ledger) acking(ids []string) {
	for _, id := range ids {
		in, pushed := l.pushed[id]
		if !l.inputs[id] && (!pushed || !executor.Unrecorded(l.st, in)) {
			l.w.wrong("an ack of %s before the log held it [scenario.ack.unstored][exec.input.acked]", id)
		}
	}
}

func (l *ledger) resolving(executorID, hash string) {
	held := l.st.Status.StartHash
	if l.st.Status.DirectorHash != nil {
		held = *l.st.Status.DirectorHash
	}
	// A parked run is resolved under the hash it last went on under too.
	if wentOn, parked := l.st.WentOnUnder(); parked && hash == wentOn {
		return
	}
	if hash != held {
		l.w.wrong("%s resolved the director under %q, not %q [scenario.director.hash][exec.resolve]", executorID, hash, held)
	}
}
