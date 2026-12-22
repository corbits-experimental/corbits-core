package node

import "intx/event"

// First is what a node made of a new run's first events: the events, or
// why it cannot start the run with them, TooLarge or BlobNotHeld.
type First struct {
	Events  []event.Event
	Refused StartResult
}

// FirstFacts are what a start or a fork read of a run id under its lease.
// First is nil when nothing was made, the run having a log.
type FirstFacts struct {
	Lease LeaseAnswer
	Fresh bool
	First *First
}

// StartFirst decides the first append of a run. A start refuses a run that
// has a log; a fork's append is tried even so, for a retry to find its own
// events in place.
func StartFirst(f FirstFacts, fork bool) Verdict[StartResult] {
	switch {
	case f.Lease.Busy:
		return Verdict[StartResult]{Answer: Busy}
	case f.Lease.Retired:
		return Verdict[StartResult]{Answer: Deleted}
	case !fork && !f.Fresh:
		return Verdict[StartResult]{Answer: Exists, Release: Unfinished}
	case f.First == nil:
		return Verdict[StartResult]{Answer: Busy}
	case f.First.Refused != "":
		return Verdict[StartResult]{Answer: f.First.Refused, Release: Finished}
	}
	return Verdict[StartResult]{
		Answer:  Started,
		Append:  &Append[StartResult]{Events: f.First.Events, Refused: Busy, Conflict: Exists},
		Release: UnfinishedIfLogged,
	}
}
