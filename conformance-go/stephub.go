package main

// The hub rows played by this runner itself: port hub is a hubTarget
// (hub.go) spoken to over HTTP, beside the conversation testee that serves
// every other target, so the stepped pass plays the whole corpus with the
// hub's HTTP requests made in Go.

import (
	"context"
	"errors"
	"sync"
	"time"
)

// stepTestee is what a row is played on: the stdio testee (stepwire.go)
// or the hub over HTTP.
type stepTestee interface {
	open(port, clock string) (any, error)
	call(handle, operation string, request, bytes any, aborted, fed bool) *waiter
	cancel(w *waiter)
	ask(op string, fields ...any) (any, error)
	advance(ms float64) error
	now() float64
}

// hubStart is the hub's clock where a row gives none (session.ts START).
const hubStart = "2026-01-01T00:00:00.000Z"

type hubWire struct {
	h       *hubTarget
	mu      sync.Mutex
	next    int
	cancels map[int]context.CancelFunc
	clock   float64
}

func newHubWire(h *hubTarget) *hubWire {
	return &hubWire{h: h, cancels: map[int]context.CancelFunc{}}
}

func (w *hubWire) open(_ string, clock string) (any, error) {
	if clock == "" {
		clock = hubStart
	}
	at, err := time.Parse(time.RFC3339Nano, clock)
	if err != nil {
		return nil, err
	}
	w.clock = float64(at.UnixMilli())
	return absent, w.h.open(clock)
}

// rawBytes is a step's bytes as the runner canonicalized them, joined.
func rawBytes(bytes any) ([]byte, error) {
	if bytes == absent || bytes == nil {
		return nil, nil
	}
	o, _ := bytes.(*object)
	if o != nil && o.at("chunks") != absent {
		var all []byte
		chunks, _ := o.at("chunks").([]any)
		for _, one := range chunks {
			b, err := decodeBytes(one)
			if err != nil {
				return nil, err
			}
			all = append(all, b...)
		}
		return all, nil
	}
	return decodeBytes(bytes)
}

func replyOf(o outcome) *object {
	switch o.kind {
	case "answer":
		return obj("answer", o.answer)
	case "refused":
		or := make([]any, 0, len(o.refused))
		for _, code := range o.refused[1:] {
			or = append(or, code)
		}
		return obj("refused", obj("code", o.refused[0], "or", or))
	}
	return obj("unsupported", o.unsupported)
}

func (w *hubWire) call(_, operation string, request, bytes any, aborted, _ bool) *waiter {
	w.mu.Lock()
	w.next++
	waiting := &waiter{id: w.next, done: make(chan struct{}), reading: make(chan struct{})}
	ctx, cancel := context.WithCancel(context.Background())
	w.cancels[waiting.id] = cancel
	w.mu.Unlock()
	if aborted {
		cancel()
	}
	go func() {
		body, err := rawBytes(bytes)
		o := unsupported(errors.New("no outcome"))
		if err != nil {
			o = unsupported(err)
		} else {
			o = w.h.call(ctx, operation, request, body)
		}
		w.mu.Lock()
		delete(w.cancels, waiting.id)
		w.mu.Unlock()
		cancel()
		waiting.reply = replyOf(o)
		close(waiting.done)
	}()
	return waiting
}

func (w *hubWire) cancel(waiting *waiter) {
	w.mu.Lock()
	cancel := w.cancels[waiting.id]
	w.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (w *hubWire) ask(op string, _ ...any) (any, error) {
	if op == "close" {
		return nil, w.h.stop()
	}
	return nil, errors.New("a hub takes no " + op)
}

func (w *hubWire) advance(ms float64) error {
	w.clock += ms
	return w.h.advance(ms)
}

func (w *hubWire) now() float64 { return w.clock }

// routed plays a row of port hub on the hub, every other on the testee.
type routed struct {
	wire    *wireTestee
	hub     *hubWire
	current stepTestee
}

func (r *routed) open(port, clock string) (any, error) {
	r.current = stepTestee(r.wire)
	if port == "hub" {
		r.current = r.hub
	}
	return r.current.open(port, clock)
}

func (r *routed) call(handle, operation string, request, bytes any, aborted, fed bool) *waiter {
	return r.current.call(handle, operation, request, bytes, aborted, fed)
}

func (r *routed) cancel(w *waiter) { r.current.cancel(w) }

func (r *routed) ask(op string, fields ...any) (any, error) { return r.current.ask(op, fields...) }

func (r *routed) advance(ms float64) error { return r.current.advance(ms) }

func (r *routed) now() float64 { return r.current.now() }
