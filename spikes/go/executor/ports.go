package executor

import (
	"context"
	"encoding/json"
	"io"

	"intx/event"
	"intx/port"
)

// LogStore is the store of record, as the executor uses it.
type LogStore interface {
	Append(ctx context.Context, req port.AppendRequest) (port.AppendResult, error)
	Read(ctx context.Context, req port.ReadRequest) ([]event.Event, error)
}

// Lease is the run's exclusive, fenced right to append.
type Lease interface {
	Acquire(ctx context.Context, req port.AcquireRequest) (port.AcquireResult, error)
	Renew(ctx context.Context, req port.RenewRequest) (port.RenewResult, error)
	Release(ctx context.Context, req port.ReleaseRequest) (port.ReleaseResult, error)
}

// Inbox is where a run's inputs wait.
type Inbox interface {
	Pull(ctx context.Context, req port.PullRequest) ([]port.NewInput, error)
	Ack(ctx context.Context, req port.AckRequest) error
}

// Driven is a driven port. Call makes one call of op and
// returns at once; the Answer it returns waits for the call to answer
// with the op's output, or with an error. An event.Failure is the op's
// failed result; any other error is a port that threw, recorded
// port-error. A call whose ctx is done answers port.Aborted at once.
//
// The call is made when Call returns, not when it is answered: the
// executor makes a batch's calls one after another, in its intents' log
// order, and then waits for their answers concurrently, so the calls are
// made in one order however their answers race.
type Driven interface {
	Call(ctx context.Context, op string, input json.RawMessage, pc port.Context) Answer
}

// Output is what a call answers: its JSON, and any bytes it hands over with
// it, which the executor puts into the run's blobs before it records them.
type Output struct {
	JSON  json.RawMessage
	Bytes []Bytes
}

// Bytes are handed over in an output: the object at At, a JSON Pointer into
// it, becomes the descriptor of the blob they are put in.
type Bytes struct {
	At, MediaType string
	Size          *int64
	Source        io.Reader
}

// Answer waits for a call's answer.
type Answer func() (Output, error)

// Blocking is a driven port written as one function that blocks until the
// call answers; its call is made when it is waited for.
type Blocking func(ctx context.Context, op string, input json.RawMessage, pc port.Context) (json.RawMessage, error)

func (f Blocking) Call(ctx context.Context, op string, input json.RawMessage, pc port.Context) Answer {
	return func() (Output, error) {
		out, err := f(ctx, op, input, pc)
		return Output{JSON: out}, err
	}
}

// Adapter serves a module: each of its ops by name, called as Driven's Call
// is. pc.Key is the call's idempotency key.
type Adapter map[string]func(ctx context.Context, input json.RawMessage, pc port.Context) Answer

// Ports are what an executor runs on. Driven holds the driven ports by
// name ("inference", "tools", ...); an intent of a port it does not hold
// is answered port-error, but tools.list, which answers no tools. Modules
// holds the adapters of modules by theirs. Blobs may be nil: values then
// stay in the log, and an op can hand over no bytes.
type Ports struct {
	LogStore LogStore
	Lease    Lease
	Inbox    Inbox
	Blobs    port.Blobs
	Driven   map[string]Driven
	Modules  map[string]Adapter
}
