package port

import (
	"context"

	"intx/event"
)

// LogStore keeps each run's events, and is where a run is fenced: it takes
// no append under a lease older than the newest it has seen.
type LogStore interface {
	Append(ctx context.Context, req AppendRequest) (AppendResult, error)
	Read(ctx context.Context, req ReadRequest) ([]event.Event, error)
	Head(ctx context.Context, req HeadRequest) (int64, error)
	ListRuns(ctx context.Context, req ListRunsRequest) (ListRunsResult, error)
	Delete(ctx context.Context, req HeadRequest) error
}

// Lease hands each run to one holder at a time. Holder answers nil for a
// run nobody holds. Listen returns once Abandoned may answer something new.
type Lease interface {
	Acquire(ctx context.Context, req AcquireRequest) (AcquireResult, error)
	Renew(ctx context.Context, req RenewRequest) (RenewResult, error)
	Release(ctx context.Context, req ReleaseRequest) (ReleaseResult, error)
	Abandoned(ctx context.Context, req AbandonedRequest) ([]Abandoned, error)
	Holder(ctx context.Context, req HeadRequest) (*Holder, error)
	Listen(ctx context.Context) error
}

// Inbox queues each run's inputs until they are acked. Listen returns once
// Waiting may answer something new.
type Inbox interface {
	Push(ctx context.Context, req PushRequest) (PushResult, error)
	Pull(ctx context.Context, req PullRequest) ([]NewInput, error)
	Ack(ctx context.Context, req AckRequest) error
	Waiting(ctx context.Context, req WaitingRequest) ([]Waiting, error)
	Listen(ctx context.Context) error
	Delete(ctx context.Context, req HeadRequest) error
	Close(ctx context.Context, req HeadRequest) error
}

// Stores are the ports a run is kept in. Blobs is nil for a node with none.
type Stores struct {
	LogStore LogStore
	Lease    Lease
	Inbox    Inbox
	Blobs    Blobs
}
