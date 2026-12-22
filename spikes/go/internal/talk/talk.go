// Package talk answers the protocol's conversations: it opens a port on
// stores of its own and makes the calls it is asked for, one JSON value a
// line, as the contract in the protocol's conformance/stepped/wire.ts has
// it.
package talk

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"
	"time"

	"intx/blob"
	"intx/event"
	"intx/memstore"
	"intx/port"
)

// Request is a line a conversation's runner sends.
type Request struct {
	ID        int             `json:"id"`
	Op        string          `json:"op"`
	Port      string          `json:"port"`
	Clock     string          `json:"clock"`
	Operation string          `json:"operation"`
	Request   json.RawMessage `json:"request"`
	Bytes     *sent           `json:"bytes"`
	Aborted   bool            `json:"aborted"`
	Fed       bool            `json:"fed"`
	Call      int             `json:"call"`
	End       bool            `json:"end"`
	MS        int64           `json:"ms"`
}

// settle is how long a call is given to be answered or to begin its wait
// before the next line is read, so calls reach a store in the order sent.
const settle = 5 * time.Millisecond

type call struct {
	cancel context.CancelFunc
	feed   *feed
}

// Testee answers one conversation at a time.
type Testee struct {
	Implementation string
	Codec          *event.Codec
	// Write sends one answer; it is called from many goroutines.
	Write func(answer map[string]any)

	mu    sync.Mutex
	calls map[int]call
	now   *time.Time // the injected clock, nil for the machine's
	ops   map[string]op
}

func (t *Testee) clock() time.Time {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.now != nil {
		return *t.now
	}
	return time.Now()
}

// Take does what one line asks.
func (t *Testee) Take(req Request) {
	if req.Op == "call" {
		t.start(req)
		return
	}
	ok, err := t.control(req)
	if err != nil {
		t.Write(map[string]any{"id": req.ID, "error": err.Error()})
		return
	}
	t.Write(map[string]any{"id": req.ID, "ok": ok})
}

func (t *Testee) control(req Request) (any, error) {
	none := map[string]any{}
	switch req.Op {
	case "hello":
		return map[string]any{
			"format": 1, "implementation": t.Implementation,
			"ports":  []string{"log-store", "lease", "inbox", "blobs", "crypto", "node"},
			"offers": []string{"another", "cancel", "held", "race", "raw-request", "fed-bytes", "timing", "node-ops", "clock", "faults"},
		}, nil
	case "open":
		return none, t.open(req)
	case "another":
		// These stores have one handle, which every caller may share.
		return none, nil
	case "feed":
		return none, t.feed(req)
	case "cancel":
		if c, ok := t.running(req.Call); ok {
			c.cancel()
		}
		return none, nil
	case "advance":
		t.advance(time.Duration(req.MS) * time.Millisecond)
		return none, nil
	case "close":
		t.close()
		return none, nil
	}
	return nil, fmt.Errorf("no op %s", req.Op)
}

func (t *Testee) open(req Request) error {
	t.close()
	if req.Clock != "" {
		at, err := event.ParseTime(req.Clock)
		if err != nil {
			return err
		}
		t.now = &at
	}
	t.calls = map[int]call{}
	stores := port.Stores{
		LogStore: memstore.NewLogStore(), Lease: memstore.NewLease(t.clock), Inbox: memstore.NewInbox(t.clock), Blobs: memstore.NewBlobs(),
	}
	switch req.Port {
	case "log-store":
		t.ops = logStoreOps(t.Codec, stores.LogStore)
	case "lease":
		t.ops = leaseOps(t.Codec, stores.Lease)
	case "inbox":
		t.ops = inboxOps(t.Codec, stores.Inbox)
	case "blobs":
		t.ops = blobsOps(t.Codec, stores.Blobs)
	case "crypto":
		t.ops = cryptoOps
	case "node":
		t.ops = openWorld(t.Codec, stores, t.clock).ops()
	default:
		return fmt.Errorf("no port %s", req.Port)
	}
	return nil
}

func (t *Testee) running(id int) (call, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	c, ok := t.calls[id]
	return c, ok
}

// close lets go of every call still running.
func (t *Testee) close() {
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, c := range t.calls {
		c.cancel()
	}
	t.calls, t.ops, t.now = nil, nil, nil
}

func (t *Testee) feed(req Request) error {
	c, ok := t.running(req.Call)
	if !ok || c.feed == nil {
		return errors.New("no such call")
	}
	if req.Bytes != nil {
		chunks, err := req.Bytes.chunks()
		if err != nil {
			return err
		}
		for _, chunk := range chunks {
			c.feed.next <- chunk
		}
	}
	if req.End {
		close(c.feed.next)
	}
	return nil
}

func (t *Testee) advance(d time.Duration) {
	t.mu.Lock()
	injected := t.now != nil
	if injected {
		at := t.now.Add(d)
		t.now = &at
	}
	t.mu.Unlock()
	if !injected {
		time.Sleep(d)
	}
}

func (t *Testee) start(req Request) {
	op, ok := t.ops[req.Operation]
	if !ok {
		t.Write(map[string]any{"id": req.ID, "unsupported": "no operation " + req.Operation})
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	if req.Aborted {
		cancel()
	}
	c := call{cancel: cancel}
	var content io.Reader
	switch {
	case req.Fed:
		c.feed = newFeed(ctx)
		content = c.feed
	case req.Bytes != nil:
		whole, err := feedOf(ctx, *req.Bytes)
		if err != nil {
			cancel()
			t.Write(map[string]any{"id": req.ID, "error": err.Error()})
			return
		}
		content = whole
	}
	t.mu.Lock()
	t.calls[req.ID] = c
	t.mu.Unlock()
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		defer cancel()
		answer, err := op(ctx, req.Request, content)
		t.mu.Lock()
		delete(t.calls, req.ID)
		t.mu.Unlock()
		if err != nil {
			t.Write(map[string]any{"id": req.ID, "refused": map[string]string{"code": codeOf(err)}})
			return
		}
		t.Write(map[string]any{"id": req.ID, "answer": answer})
	}()
	if c.feed != nil {
		go func() {
			select {
			case <-c.feed.asked:
				t.Write(map[string]any{"id": req.ID, "reading": true})
			case <-finished:
			}
		}()
	}
	select {
	case <-finished:
	case <-time.After(settle):
	}
}

func codeOf(err error) string {
	var closed *port.RunClosed
	var fault *Fault
	switch {
	case errors.Is(err, context.Canceled):
		return "aborted"
	case errors.Is(err, blob.ErrSize):
		return "blob-size"
	case errors.As(err, &closed):
		return "run-closed"
	case errors.As(err, &fault):
		return "fault"
	}
	return "invalid-request"
}
