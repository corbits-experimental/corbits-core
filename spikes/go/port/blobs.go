package port

import (
	"context"
	"errors"
	"io"
)

// BlobDescriptor names bytes a run holds.
type BlobDescriptor struct {
	Blob      string `json:"blob"`
	MediaType string `json:"mediaType"`
	Size      int64  `json:"size"`
}

// ByteRange is a part of a blob's content.
type ByteRange struct {
	Offset int64 `json:"offset"`
	Length int64 `json:"length"`
}

// PutBlobRequest puts content into a run: Size, when given, is how many
// bytes Bytes holds; Stored says Bytes begins with its salt.
type PutBlobRequest struct {
	RunID  string
	Size   *int64
	Bytes  io.Reader
	Stored bool
}

type PutBlobResult struct {
	Blob string `json:"blob"`
	Size int64  `json:"size"`
}

// GetBlobRequest asks for a blob's content, or a range of it, or with
// Stored for its stored bytes, salt first.
type GetBlobRequest struct {
	RunID  string     `json:"runId"`
	Blob   string     `json:"blob"`
	Range  *ByteRange `json:"range,omitzero"`
	Stored bool       `json:"stored,omitzero"`
}

// BlobBody is a blob's whole size and the bytes asked for.
type BlobBody struct {
	Size  int64
	Bytes io.Reader
}

type StatBlobsRequest struct {
	RunID string   `json:"runId"`
	IDs   []string `json:"ids"`
}

// DeleteBlobsRequest deletes a run's blobs: those of IDs, all but those of
// Except, or every one when both are nil.
type DeleteBlobsRequest struct {
	RunID  string    `json:"runId"`
	IDs    *[]string `json:"ids,omitzero"`
	Except *[]string `json:"except,omitzero"`
}

// Failure refuses a request that names both what to delete and what to
// keep.
func (r DeleteBlobsRequest) Failure() error {
	if r.IDs == nil || r.Except == nil {
		return nil
	}
	return errors.New("a blobs delete names ids or except, not both")
}

// Blobs is a run's store of bytes. Get answers nil, and Stat a nil size,
// for a blob the run does not hold.
type Blobs interface {
	Put(ctx context.Context, req PutBlobRequest) (PutBlobResult, error)
	Get(ctx context.Context, req GetBlobRequest) (*BlobBody, error)
	Stat(ctx context.Context, req StatBlobsRequest) ([]*int64, error)
	Delete(ctx context.Context, req DeleteBlobsRequest) error
	Close(ctx context.Context, req HeadRequest) error
}
