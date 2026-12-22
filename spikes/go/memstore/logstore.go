// Package memstore holds in-memory adapters of the log store, lease, inbox
// and blobs ports, for tests and a single-process node.
package memstore

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"sync"

	"intx/event"
	"intx/jsonv"
	"intx/payload"
	"intx/port"
)

// LogStore keeps each run's events in memory.
type LogStore struct {
	mu      sync.Mutex
	runs    map[string]*runLog
	appends int
}

type runLog struct {
	events []event.Event
	lease  int64 // the greatest lease accepted
	seqOf  map[string]int64
	// last numbers the store's append that wrote this run's newest events.
	last   int
	labels map[string]string
	ended  bool
}

// NewLogStore is a store holding no run.
func NewLogStore() *LogStore { return &LogStore{runs: map[string]*runLog{}} }

// events are a run's, none for a run the store does not know.
func (s *LogStore) events(runID string) []event.Event {
	if r, ok := s.runs[runID]; ok {
		return r.events
	}
	return nil
}

// Append answers as port.JudgeAppend does, and writes what it says to.
func (s *LogStore) Append(ctx context.Context, req port.AppendRequest) (port.AppendResult, error) {
	if err := ctx.Err(); err != nil {
		return port.AppendResult{}, err
	}
	for i, e := range req.Events {
		if large := payload.TooLarge(payload.Of(e), nil, 0); large != "" {
			return port.AppendResult{}, fmt.Errorf("malformed append: events[%d]: %s", i, large)
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	r, known := s.runs[req.RunID]
	if !known {
		r = &runLog{seqOf: map[string]int64{}}
	}
	head := int64(len(r.events))
	result, write := port.JudgeAppend(port.AppendState{Placed: r.seqOf, Head: head, Current: r.lease}, req)
	if !write {
		return result, nil
	}
	s.runs[req.RunID] = r
	r.lease = req.Lease
	if len(req.Events) == 0 {
		return port.AppendResult{OK: true, Head: head}, nil
	}
	s.appends++
	r.last = s.appends
	for _, e := range req.Events {
		head++
		e.Seq = head
		r.seqOf[e.ID] = head
		r.events = append(r.events, e)
		r.ended = r.ended || event.Terminal(e.Kind)
		if d, ok := e.Data.(event.RunStartedData); ok && head == 1 {
			r.labels = d.Labels
		}
	}
	return port.AppendResult{OK: true, Head: head}, nil
}

// Read returns events in seq order from FromSeq (1 unless given).
func (s *LogStore) Read(ctx context.Context, req port.ReadRequest) ([]event.Event, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	events := s.events(req.RunID)
	out := events[min(max(req.FromSeq, 1)-1, int64(len(events))):]
	if req.Limit != nil && len(out) > *req.Limit {
		out = out[:*req.Limit]
	}
	return append([]event.Event{}, within(out, req.MaxBytes, payload.Of)...), nil
}

// within is as many of items as take at most maxBytes of JSON, though
// always the first; all of them for no maxBytes.
func within[T any](items []T, maxBytes int, shown func(T) payload.Event) []T {
	if maxBytes == 0 {
		return items
	}
	total := 0
	for i, item := range items {
		if total += jsonv.Size(shown(item)); total > maxBytes && i > 0 {
			return items[:i]
		}
	}
	return items
}

// Head is the run's last seq, 0 for an unknown run.
func (s *LogStore) Head(ctx context.Context, req port.HeadRequest) (int64, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return int64(len(s.events(req.RunID))), nil
}

// ListRuns pages through the runs in the order of their last append. A
// cursor is the number of that append for the last run it answered.
func (s *LogStore) ListRuns(ctx context.Context, req port.ListRunsRequest) (port.ListRunsResult, error) {
	page := port.ListRunsResult{RunIDs: []string{}}
	from := 0
	if req.Cursor != nil {
		n, err := strconv.Atoi(*req.Cursor)
		if err != nil {
			return page, fmt.Errorf("cursor %q is not one this store answered", *req.Cursor)
		}
		from = n
	}
	if err := ctx.Err(); err != nil {
		return page, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ids := slices.SortedFunc(maps.Keys(s.runs), func(a, b string) int { return s.runs[a].last - s.runs[b].last })
	if req.Newest {
		slices.Reverse(ids)
	}
	for _, id := range ids {
		r := s.runs[id]
		passed := req.Cursor != nil && (r.last == from || (r.last < from) != req.Newest)
		if passed || len(r.events) == 0 || (req.Live && r.ended) || !hasLabels(r.labels, req.Labels) {
			continue
		}
		if req.Limit != nil && len(page.RunIDs) >= *req.Limit {
			break
		}
		page.RunIDs = append(page.RunIDs, id)
		page.Cursor = strconv.Itoa(r.last)
	}
	return page, nil
}

func hasLabels(labels, wanted map[string]string) bool {
	for name, value := range wanted {
		if held, ok := labels[name]; !ok || held != value {
			return false
		}
	}
	return true
}

// Delete forgets a run, its lease numbers too.
func (s *LogStore) Delete(ctx context.Context, req port.HeadRequest) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.runs, req.RunID)
	return nil
}
