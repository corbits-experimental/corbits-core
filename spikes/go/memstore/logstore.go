// Package memstore holds in-memory adapters of the log store, lease and
// inbox ports, for tests and a single-process node.
package memstore

import (
	"context"
	"sync"

	"intx/event"
	"intx/port"
)

// LogStore keeps each run's events in memory.
type LogStore struct {
	mu   sync.Mutex
	runs map[string]*runLog
}

type runLog struct {
	events []event.Event
	lease  int64 // the greatest lease accepted
	seqOf  map[string]int64
}

// NewLogStore is a store holding no run.
func NewLogStore() *LogStore { return &LogStore{runs: map[string]*runLog{}} }

func (s *LogStore) run(id string) *runLog {
	r, ok := s.runs[id]
	if !ok {
		r = &runLog{seqOf: map[string]int64{}}
		s.runs[id] = r
	}
	return r
}

// Append answers with the precedence of §2.2: a retry already in place,
// then LeaseLost, then the fencing append, then SequenceConflict, then
// DuplicateEvent.
func (s *LogStore) Append(ctx context.Context, req port.AppendRequest) (port.AppendResult, error) {
	if err := ctx.Err(); err != nil {
		return port.AppendResult{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.run(req.RunID)
	head := int64(len(r.events))
	if len(req.Events) > 0 && req.ExpectedSeq != nil && r.inPlace(req.Events, *req.ExpectedSeq) {
		return port.AppendResult{OK: true, Head: head}, nil
	}
	if req.Lease < r.lease {
		return port.AppendResult{Error: port.LeaseLost}, nil
	}
	r.lease = req.Lease
	if len(req.Events) == 0 {
		return port.AppendResult{OK: true, Head: head}, nil
	}
	if req.ExpectedSeq == nil || *req.ExpectedSeq != head {
		return port.AppendResult{Error: port.SequenceConflict}, nil
	}
	for _, e := range req.Events {
		if _, dup := r.seqOf[e.ID]; dup {
			return port.AppendResult{Error: port.DuplicateEvent}, nil
		}
	}
	for _, e := range req.Events {
		head++
		e.Seq = head
		r.seqOf[e.ID] = head
		r.events = append(r.events, e)
	}
	return port.AppendResult{OK: true, Head: head}, nil
}

func (r *runLog) inPlace(events []event.Event, expected int64) bool {
	for i, e := range events {
		if seq, ok := r.seqOf[e.ID]; !ok || seq != expected+int64(i)+1 {
			return false
		}
	}
	return true
}

// Read returns events in seq order from FromSeq (1 unless given).
func (s *LogStore) Read(ctx context.Context, req port.ReadRequest) ([]event.Event, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	r, ok := s.runs[req.RunID]
	if !ok {
		return []event.Event{}, nil
	}
	from := max(req.FromSeq, 1) - 1
	if from >= int64(len(r.events)) {
		return []event.Event{}, nil
	}
	out := r.events[from:]
	if req.Limit > 0 && len(out) > req.Limit {
		out = out[:req.Limit]
	}
	return append([]event.Event(nil), out...), nil
}

// Head is the run's last seq, 0 for an unknown run.
func (s *LogStore) Head(ctx context.Context, req port.HeadRequest) (int64, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if r, ok := s.runs[req.RunID]; ok {
		return int64(len(r.events)), nil
	}
	return 0, nil
}
