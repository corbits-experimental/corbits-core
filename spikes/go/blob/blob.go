// Package blob holds what every blob store does alike: a blob's stored
// bytes are a random salt then its content, its name the hash of both, and
// a read serves the part of the content a range asks for.
package blob

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"

	"intx/port"
)

const (
	// SaltBytes is how much salt goes before a blob's content.
	SaltBytes = 16
	// MaxBytes is the most content a blob on a network edge may have.
	MaxBytes = 64 * 1024 * 1024
)

// Name is the name of stored bytes, salt and content.
func Name(stored []byte) string {
	sum := sha256.Sum256(stored)
	return "sha256-" + hex.EncodeToString(sum[:])
}

// ErrSize is a put whose bytes are not as many as it stated.
var ErrSize = errors.New("a blob put stated another number of bytes than it sent")

// Store reads a put whole and answers its stored bytes and what the put
// answers. A put of stored bytes brings its salt; any other is given one.
func Store(ctx context.Context, req port.PutBlobRequest) ([]byte, port.PutBlobResult, error) {
	var stored bytes.Buffer
	if !req.Stored {
		salt := make([]byte, SaltBytes)
		_, _ = rand.Read(salt)
		stored.Write(salt)
	}
	var content io.Reader = reader{ctx, req.Bytes}
	if req.Size != nil {
		// One byte more than stated is enough to refuse it.
		content = io.LimitReader(content, *req.Size+SaltBytes+1)
	}
	if _, err := io.Copy(&stored, content); err != nil {
		return nil, port.PutBlobResult{}, err
	}
	size := int64(stored.Len()) - SaltBytes
	if size < 0 || (req.Size != nil && size != *req.Size) {
		return nil, port.PutBlobResult{}, fmt.Errorf("%w: run %s", ErrSize, req.RunID)
	}
	return stored.Bytes(), port.PutBlobResult{Blob: Name(stored.Bytes()), Size: size}, nil
}

// reader stops reading once ctx is done.
type reader struct {
	ctx context.Context
	r   io.Reader
}

func (r reader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.r.Read(p)
}

// ServedRange is the part of a blob of size bytes a range is served.
func ServedRange(size int64, r *port.ByteRange) port.ByteRange {
	if r == nil {
		return port.ByteRange{Length: size}
	}
	offset := min(r.Offset, size)
	return port.ByteRange{Offset: offset, Length: min(r.Length, size-offset)}
}

// Body is what a get of stored bytes answers.
func Body(stored []byte, req port.GetBlobRequest) *port.BlobBody {
	size := int64(len(stored)) - SaltBytes
	if req.Stored {
		return &port.BlobBody{Size: size, Bytes: bytes.NewReader(stored)}
	}
	served := ServedRange(size, req.Range)
	content := stored[SaltBytes:]
	return &port.BlobBody{Size: size, Bytes: bytes.NewReader(content[served.Offset : served.Offset+served.Length])}
}
