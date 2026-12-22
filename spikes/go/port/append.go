package port

import "intx/event"

// AppendState is what a log store holds that judges an append: the seq of
// each of the request's event ids already in the log, the head, and the
// greatest lease it has taken, 0 for none.
type AppendState struct {
	Placed  map[string]int64
	Head    int64
	Current int64
}

// JudgeAppend is a store's verdict on an append: write says to write its
// events; otherwise the result is the answer. An append already in place
// is answered as it was the first time, whatever its lease.
func JudgeAppend(s AppendState, req AppendRequest) (result AppendResult, write bool) {
	expected := int64(0)
	if req.ExpectedSeq != nil {
		expected = *req.ExpectedSeq
	}
	if len(req.Events) > 0 && inPlace(s.Placed, expected, req.Events) {
		return AppendResult{OK: true, Head: s.Head}, false
	}
	switch {
	case req.Lease < s.Current:
		return AppendResult{Error: LeaseLost}, false
	case len(req.Events) == 0:
		return AppendResult{}, true
	case expected != s.Head:
		return AppendResult{Error: SequenceConflict}, false
	}
	seen := map[string]bool{}
	for _, e := range req.Events {
		if _, placed := s.Placed[e.ID]; placed || seen[e.ID] {
			return AppendResult{Error: DuplicateEvent}, false
		}
		seen[e.ID] = true
	}
	return AppendResult{}, true
}

func inPlace(placed map[string]int64, expected int64, events []event.Event) bool {
	for i, e := range events {
		if placed[e.ID] != expected+int64(i)+1 {
			return false
		}
	}
	return true
}
