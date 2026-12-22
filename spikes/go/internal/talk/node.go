package talk

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"io"
	"maps"
	"time"

	"intx/event"
	"intx/node"
	"intx/port"
	"intx/state"
)

// world is the node a conversation talks to, on stores it may also reach
// itself, and the faults between them.
type world struct {
	codec  *event.Codec
	stores port.Stores
	faults *faults
	clock  func() time.Time
	node   node.Node
}

func openWorld(c *event.Codec, stores port.Stores, clock func() time.Time) *world {
	w := &world{codec: c, stores: stores, faults: newFaults(), clock: clock}
	w.configure(settings{})
	return w
}

// settings are what a conversation makes the node anew with.
type settings struct {
	Spill      *struct{ Over int } `json:"spill"`
	LeaseTTLMs int64               `json:"leaseTtlMs"`
	IDs        []string            `json:"ids"`
	Now        string              `json:"now"`
	Blobs      *bool               `json:"blobs"`
}

func (w *world) configure(s settings) {
	w.node = node.Node{
		Stores: w.faults.on(w.stores), Codec: w.codec, ExecutorID: "node", Clock: w.clock,
		LeaseTTL: time.Duration(s.LeaseTTLMs) * time.Millisecond,
		IDs: func() string {
			if len(s.IDs) == 0 {
				return rand.Text()
			}
			id := s.IDs[0]
			s.IDs = s.IDs[1:]
			return id
		},
	}
	if s.Spill != nil {
		w.node.SpillOver = &s.Spill.Over
	}
	if s.Blobs != nil && !*s.Blobs {
		w.node.Stores.Blobs = nil
	}
	if at, err := event.ParseTime(s.Now); err == nil {
		w.node.Clock = func() time.Time { return at }
	}
}

// asked is a node call's request: each call names some of these.
type asked struct {
	RunID     string           `json:"runId"`
	Principal string           `json:"principal"`
	Values    []event.ValueRef `json:"values"`
	Input     json.RawMessage  `json:"input"`
	Now       string           `json:"now"`
	Call      string           `json:"call"`
	Nth       *int             `json:"nth"`
}

func (a asked) armed() (string, int) {
	if a.Nth != nil {
		return a.Call, *a.Nth
	}
	return a.Call, 1
}

func ask[Req any](f func(ctx context.Context, req Req) (any, error)) op {
	return func(ctx context.Context, raw json.RawMessage, _ io.Reader) (any, error) {
		var req Req
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &req); err != nil {
				return nil, err
			}
		}
		return f(ctx, req)
	}
}

// done is { ok: true, ...of }, or the refusal.
func done(refused *event.Failure, err error, of map[string]any) (any, error) {
	if err != nil {
		return nil, err
	}
	if refused != nil {
		return map[string]any{"ok": false, "error": refused}, nil
	}
	out := map[string]any{"ok": true}
	maps.Copy(out, of)
	return out, nil
}

func (w *world) ops() map[string]op {
	out := map[string]op{
		"faults.fail":  ask(func(_ context.Context, a asked) (any, error) { w.faults.fail(a.armed()); return nil, nil }),
		"faults.hold":  ask(func(_ context.Context, a asked) (any, error) { w.faults.hold(a.armed()); return nil, nil }),
		"faults.go":    ask(func(_ context.Context, a asked) (any, error) { return nil, w.faults.release(a.Call) }),
		"faults.calls": ask(func(context.Context, asked) (any, error) { return w.faults.calls(), nil }),
		"faults.reached": ask(func(_ context.Context, a asked) (any, error) {
			h, err := w.faults.held(a.Call)
			if err == nil {
				<-h.reached
			}
			return nil, err
		}),
		"node.configure":    ask(func(_ context.Context, s settings) (any, error) { w.configure(s); return nil, nil }),
		"node.start":        ask(func(ctx context.Context, d node.StartDuty) (any, error) { return w.node.Start(ctx, d.RunID, d.Duty) }),
		"node.fork":         ask(w.fork),
		"node.push-input":   ask(w.pushInput),
		"node.serve-duties": ask(w.serveDuties),
		"node.settle":       ask(w.settle),
		"node.erase-run": ask(func(ctx context.Context, a asked) (any, error) {
			refused, err := w.node.EraseRun(ctx, a.RunID, a.Principal)
			return done(refused, err, nil)
		}),
		"node.erase-values": ask(func(ctx context.Context, a asked) (any, error) {
			refused, err := w.node.EraseValues(ctx, a.RunID, a.Values, a.Principal)
			return done(refused, err, nil)
		}),
		"node.erase-unnamed": ask(func(ctx context.Context, a asked) (any, error) {
			refused, err := w.node.EraseUnnamed(ctx, a.RunID)
			return done(refused, err, nil)
		}),
		"node.delete-run": ask(func(ctx context.Context, a asked) (any, error) {
			refused, err := w.node.DeleteRun(ctx, a.RunID)
			return done(refused, err, nil)
		}),
	}
	for prefix, table := range map[string]map[string]op{
		"log-store.": logStoreOps(w.codec, w.stores.LogStore), "lease.": leaseOps(w.codec, w.stores.Lease),
		"inbox.": inboxOps(w.codec, w.stores.Inbox), "blobs.": blobsOps(w.codec, w.stores.Blobs),
	} {
		for name, op := range table {
			out[prefix+name] = op
		}
	}
	return out
}

func (w *world) fork(ctx context.Context, req node.ForkRequest) (any, error) {
	runID, refused, err := w.node.Fork(ctx, req)
	return done(refused, err, map[string]any{"runId": runID})
}

func (w *world) pushInput(ctx context.Context, a asked) (any, error) {
	accept := func(s *state.Run) (port.NewInput, *event.Failure) { return node.AcceptInput(w.codec, s, a.Input) }
	in, refused, err := w.node.PushInput(ctx, a.RunID, accept, a.Principal)
	return done(refused, err, map[string]any{"input": in})
}

func (w *world) serveDuties(ctx context.Context, a asked) (any, error) {
	run, err := w.node.State(ctx, a.RunID)
	if err != nil {
		return nil, err
	}
	var now *time.Time
	if at, err := event.ParseTime(a.Now); err == nil {
		now = &at
	}
	return w.node.ServeDuties(ctx, run, now)
}

func (w *world) settle(ctx context.Context, a asked) (any, error) {
	run, err := w.node.State(ctx, a.RunID)
	if err != nil {
		return nil, err
	}
	return w.node.Settle(ctx, run)
}
