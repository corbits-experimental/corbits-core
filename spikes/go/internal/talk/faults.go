package talk

import (
	"context"
	"fmt"
	"sync"

	"intx/event"
	"intx/port"
)

// Fault is what a store call fails with when a conversation says it does.
type Fault struct{ Call string }

func (f *Fault) Error() string { return "the conversation failed " + f.Call }

type hold struct{ reached, gone chan struct{} }

// faults counts the calls a node makes on its stores, and holds or fails
// those a conversation names, by the call and how many of it came before.
type faults struct {
	mu     sync.Mutex
	counts map[string]int
	fails  map[string]bool
	armed  map[string]*hold
	holds  map[string]*hold
	made   []string
}

func newFaults() *faults {
	return &faults{counts: map[string]int{}, fails: map[string]bool{}, armed: map[string]*hold{}, holds: map[string]*hold{}, made: []string{}}
}

func nth(call string, n int) string { return fmt.Sprintf("%s#%d", call, n) }

func (f *faults) fail(call string, n int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.fails[nth(call, n)] = true
}

func (f *faults) hold(call string, n int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	h := &hold{make(chan struct{}), make(chan struct{})}
	f.armed[nth(call, n)], f.holds[call] = h, h
}

func (f *faults) held(call string) (*hold, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if h, ok := f.holds[call]; ok {
		return h, nil
	}
	return nil, fmt.Errorf("no call %s is held", call)
}

func (f *faults) release(call string) error {
	h, err := f.held(call)
	if err != nil {
		return err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.holds, call)
	close(h.gone)
	return nil
}

// calls are those made since it was last asked.
func (f *faults) calls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	made := f.made
	f.made = []string{}
	return made
}

// before is made before each store call.
func (f *faults) before(call string) error {
	f.mu.Lock()
	f.counts[call]++
	f.made = append(f.made, call)
	key := nth(call, f.counts[call])
	fails, h := f.fails[key], f.armed[key]
	f.mu.Unlock()
	if fails {
		return &Fault{call}
	}
	if h != nil {
		close(h.reached)
		<-h.gone
	}
	return nil
}

func through[Req, Out any](f *faults, call string, ctx context.Context, req Req, method func(context.Context, Req) (Out, error)) (Out, error) {
	if err := f.before(call); err != nil {
		var none Out
		return none, err
	}
	return method(ctx, req)
}

func throughSilent[Req any](f *faults, call string, ctx context.Context, req Req, method func(context.Context, Req) error) error {
	if err := f.before(call); err != nil {
		return err
	}
	return method(ctx, req)
}

// on is stores whose every call goes through the faults.
func (f *faults) on(s port.Stores) port.Stores {
	return port.Stores{LogStore: logStore{s.LogStore, f}, Lease: lease{s.Lease, f}, Inbox: inbox{s.Inbox, f}, Blobs: blobs{s.Blobs, f}}
}

type logStore struct {
	port.LogStore
	f *faults
}

func (s logStore) Append(ctx context.Context, req port.AppendRequest) (port.AppendResult, error) {
	return through(s.f, "log-store.append", ctx, req, s.LogStore.Append)
}

func (s logStore) Read(ctx context.Context, req port.ReadRequest) ([]event.Event, error) {
	return through(s.f, "log-store.read", ctx, req, s.LogStore.Read)
}

func (s logStore) Head(ctx context.Context, req port.HeadRequest) (int64, error) {
	return through(s.f, "log-store.head", ctx, req, s.LogStore.Head)
}

func (s logStore) ListRuns(ctx context.Context, req port.ListRunsRequest) (port.ListRunsResult, error) {
	return through(s.f, "log-store.list-runs", ctx, req, s.LogStore.ListRuns)
}

func (s logStore) Delete(ctx context.Context, req port.HeadRequest) error {
	return throughSilent(s.f, "log-store.delete", ctx, req, s.LogStore.Delete)
}

type lease struct {
	port.Lease
	f *faults
}

func (l lease) Acquire(ctx context.Context, req port.AcquireRequest) (port.AcquireResult, error) {
	return through(l.f, "lease.acquire", ctx, req, l.Lease.Acquire)
}

func (l lease) Renew(ctx context.Context, req port.RenewRequest) (port.RenewResult, error) {
	return through(l.f, "lease.renew", ctx, req, l.Lease.Renew)
}

func (l lease) Release(ctx context.Context, req port.ReleaseRequest) (port.ReleaseResult, error) {
	return through(l.f, "lease.release", ctx, req, l.Lease.Release)
}

func (l lease) Abandoned(ctx context.Context, req port.AbandonedRequest) ([]port.Abandoned, error) {
	return through(l.f, "lease.abandoned", ctx, req, l.Lease.Abandoned)
}

func (l lease) Holder(ctx context.Context, req port.HeadRequest) (*port.Holder, error) {
	return through(l.f, "lease.holder", ctx, req, l.Lease.Holder)
}

type inbox struct {
	port.Inbox
	f *faults
}

func (in inbox) Push(ctx context.Context, req port.PushRequest) (port.PushResult, error) {
	return through(in.f, "inbox.push", ctx, req, in.Inbox.Push)
}

func (in inbox) Pull(ctx context.Context, req port.PullRequest) ([]port.NewInput, error) {
	return through(in.f, "inbox.pull", ctx, req, in.Inbox.Pull)
}

func (in inbox) Ack(ctx context.Context, req port.AckRequest) error {
	return throughSilent(in.f, "inbox.ack", ctx, req, in.Inbox.Ack)
}

func (in inbox) Waiting(ctx context.Context, req port.WaitingRequest) ([]port.Waiting, error) {
	return through(in.f, "inbox.waiting", ctx, req, in.Inbox.Waiting)
}

func (in inbox) Delete(ctx context.Context, req port.HeadRequest) error {
	return throughSilent(in.f, "inbox.delete", ctx, req, in.Inbox.Delete)
}

func (in inbox) Close(ctx context.Context, req port.HeadRequest) error {
	return throughSilent(in.f, "inbox.close", ctx, req, in.Inbox.Close)
}

type blobs struct {
	port.Blobs
	f *faults
}

func (b blobs) Put(ctx context.Context, req port.PutBlobRequest) (port.PutBlobResult, error) {
	return through(b.f, "blobs.put", ctx, req, b.Blobs.Put)
}

func (b blobs) Get(ctx context.Context, req port.GetBlobRequest) (*port.BlobBody, error) {
	return through(b.f, "blobs.get", ctx, req, b.Blobs.Get)
}

func (b blobs) Stat(ctx context.Context, req port.StatBlobsRequest) ([]*int64, error) {
	return through(b.f, "blobs.stat", ctx, req, b.Blobs.Stat)
}

func (b blobs) Delete(ctx context.Context, req port.DeleteBlobsRequest) error {
	return throughSilent(b.f, "blobs.delete", ctx, req, b.Blobs.Delete)
}

func (b blobs) Close(ctx context.Context, req port.HeadRequest) error {
	return throughSilent(b.f, "blobs.close", ctx, req, b.Blobs.Close)
}
