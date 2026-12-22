package memstore

import (
	"cmp"
	"context"
	"slices"
	"sync"

	"intx/blob"
	"intx/port"
)

// Blobs keeps each run's blobs in memory.
type Blobs struct {
	mu     sync.Mutex
	runs   map[string]map[string][]byte
	closed map[string]bool
}

// NewBlobs is a store holding nothing.
func NewBlobs() *Blobs {
	return &Blobs{runs: map[string]map[string][]byte{}, closed: map[string]bool{}}
}

// Put holds a blob, unless its run is closed before or while it is read.
func (b *Blobs) Put(ctx context.Context, req port.PutBlobRequest) (port.PutBlobResult, error) {
	if err := b.open(ctx, req.RunID); err != nil {
		return port.PutBlobResult{}, err
	}
	stored, put, err := blob.Store(ctx, req)
	if err != nil {
		return port.PutBlobResult{}, err
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed[req.RunID] {
		return port.PutBlobResult{}, &port.RunClosed{RunID: req.RunID}
	}
	if b.runs[req.RunID] == nil {
		b.runs[req.RunID] = map[string][]byte{}
	}
	b.runs[req.RunID][put.Blob] = stored
	return put, nil
}

func (b *Blobs) open(ctx context.Context, runID string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed[runID] {
		return &port.RunClosed{RunID: runID}
	}
	return ctx.Err()
}

// Get answers a blob's bytes, or nil for one the run does not hold.
func (b *Blobs) Get(ctx context.Context, req port.GetBlobRequest) (*port.BlobBody, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	stored, ok := b.runs[req.RunID][req.Blob]
	if !ok || ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return blob.Body(stored, req), nil
}

// Stat answers each blob's size, nil for one the run does not hold.
func (b *Blobs) Stat(ctx context.Context, req port.StatBlobsRequest) ([]*int64, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	sizes := make([]*int64, len(req.IDs))
	for i, id := range req.IDs {
		if stored, ok := b.runs[req.RunID][id]; ok {
			size := int64(len(stored)) - blob.SaltBytes
			sizes[i] = &size
		}
	}
	return sizes, ctx.Err()
}

// Delete deletes the blobs the request names.
func (b *Blobs) Delete(ctx context.Context, req port.DeleteBlobsRequest) error {
	if err := cmp.Or(ctx.Err(), req.Failure()); err != nil {
		return err
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	held := b.runs[req.RunID]
	switch {
	case req.IDs != nil:
		for _, id := range *req.IDs {
			delete(held, id)
		}
	case req.Except != nil:
		for id := range held {
			if !slices.Contains(*req.Except, id) {
				delete(held, id)
			}
		}
	default:
		delete(b.runs, req.RunID)
	}
	return nil
}

// Close deletes a run's blobs and refuses every later put into it.
func (b *Blobs) Close(ctx context.Context, req port.HeadRequest) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.closed[req.RunID] = true
	delete(b.runs, req.RunID)
	return nil
}
