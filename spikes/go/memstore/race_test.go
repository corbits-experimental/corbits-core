package memstore

import (
	"encoding/json"
	"fmt"
	"sync"
	"testing"
	"time"

	"intx/port"
)

// The conversations ask a store one thing after another; here many ask at
// once, and the race detector watches.

const askers = 16

// atOnce runs f for each asker together.
func atOnce(f func(i int)) {
	var all sync.WaitGroup
	for i := range askers {
		all.Go(func() { f(i) })
	}
	all.Wait()
}

func TestOneOfManyTakesALease(t *testing.T) {
	leases := NewLease(time.Now)
	won := make([]port.AcquireResult, askers)
	atOnce(func(i int) {
		var err error
		won[i], err = leases.Acquire(t.Context(), port.AcquireRequest{RunID: "r", ExecutorID: fmt.Sprint("e", i), TTLMs: 60_000})
		if err != nil {
			t.Error(err)
		}
	})
	winner := -1
	for i, r := range won {
		if r.OK && winner >= 0 {
			t.Errorf("e%d and e%d both hold the lease", winner, i)
		}
		if r.OK {
			winner = i
		}
	}
	if winner < 0 {
		t.Fatal("nobody took a free lease")
	}
	for i, r := range won {
		if i != winner && r.HeldBy != fmt.Sprint("e", winner) {
			t.Errorf("e%d was told %q holds it, not e%d", i, r.HeldBy, winner)
		}
	}
}

func TestAnInputPushedByManyIsQueuedOnce(t *testing.T) {
	inbox := NewInbox(time.Now)
	var in port.NewInput
	if err := json.Unmarshal([]byte(`{"id":"in-1","kind":"input.message","data":{"message":{"role":"user","content":"hi"}}}`), &in); err != nil {
		t.Fatal(err)
	}
	atOnce(func(int) {
		if _, err := inbox.Push(t.Context(), port.PushRequest{RunID: "r", Input: in}); err != nil {
			t.Error(err)
		}
	})
	got, err := inbox.Pull(t.Context(), port.PullRequest{RunID: "r", Max: askers})
	if err != nil || len(got) != 1 {
		t.Errorf("pulled %d inputs, %v", len(got), err)
	}
}
