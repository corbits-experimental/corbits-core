package executor

import (
	"context"
	"encoding/json"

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
	Release(ctx context.Context, req port.ReleaseRequest) error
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

// Answer waits for a call's answer.
type Answer func() (json.RawMessage, error)

// Blocking is a driven port written as one function that blocks until the
// call answers; its call is made when it is waited for.
type Blocking func(ctx context.Context, op string, input json.RawMessage, pc port.Context) (json.RawMessage, error)

func (f Blocking) Call(ctx context.Context, op string, input json.RawMessage, pc port.Context) Answer {
	return func() (json.RawMessage, error) { return f(ctx, op, input, pc) }
}

// Ports are what an executor runs on. Driven holds the driven ports by
// name ("inference", "tools", ...); an intent of a port it does not hold
// is answered port-error, but tools.list, which answers no tools.
type Ports struct {
	LogStore LogStore
	Lease    Lease
	Inbox    Inbox
	Driven   map[string]Driven
}
