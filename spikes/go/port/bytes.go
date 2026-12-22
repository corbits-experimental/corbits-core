package port

import (
	"context"
	"fmt"
	"io"
)

// BytesReader reads the bytes a descriptor names, from the run a call
// serves: whole, or the part r asks for. Bytes the run does not hold are
// BytesAbsent.
type BytesReader interface {
	Open(ctx context.Context, d BlobDescriptor, r *ByteRange) (io.Reader, error)
}

// BytesAbsent is a read of a blob its run does not hold.
type BytesAbsent struct{ RunID, Blob string }

func (e *BytesAbsent) Error() string {
	return fmt.Sprintf("run %s does not hold blob %s", e.RunID, e.Blob)
}

// RunBytes reads the blobs of one run; with no store it holds none.
type RunBytes struct {
	Blobs Blobs
	RunID string
}

func (b RunBytes) Open(ctx context.Context, d BlobDescriptor, r *ByteRange) (io.Reader, error) {
	if b.Blobs == nil {
		return nil, &BytesAbsent{b.RunID, d.Blob}
	}
	held, err := b.Blobs.Get(ctx, GetBlobRequest{RunID: b.RunID, Blob: d.Blob, Range: r})
	switch {
	case err != nil:
		return nil, err
	case held == nil:
		return nil, &BytesAbsent{b.RunID, d.Blob}
	}
	return held.Bytes, nil
}
