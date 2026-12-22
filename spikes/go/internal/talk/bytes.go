package talk

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"sync"
)

// sent is bytes as a conversation writes them: whole, or in chunks that
// close or break off.
type sent struct {
	Base64 *[]byte           `json:"base64"`
	Chunks []json.RawMessage `json:"chunks"`
	End    string            `json:"end"`
}

var errBroke = errors.New("the bytes ended in an error")

func (s sent) chunks() ([][]byte, error) {
	if s.Base64 != nil {
		return [][]byte{*s.Base64}, nil
	}
	out := make([][]byte, len(s.Chunks))
	for i, raw := range s.Chunks {
		var one sent
		if err := json.Unmarshal(raw, &one); err != nil {
			return nil, err
		}
		if one.Base64 == nil {
			return nil, errors.New("a chunk is base64")
		}
		out[i] = *one.Base64
	}
	return out, nil
}

func encoded(b []byte) map[string]string {
	return map[string]string{"base64": base64.StdEncoding.EncodeToString(b)}
}

// feed is a reader of bytes that come chunk by chunk. asked is closed at
// its first read.
type feed struct {
	ctx   context.Context
	once  sync.Once
	asked chan struct{}
	next  chan []byte
	left  []byte
	end   error
}

func newFeed(ctx context.Context) *feed {
	return &feed{ctx: ctx, asked: make(chan struct{}), next: make(chan []byte, 64), end: io.EOF}
}

// feedOf is a feed that has all its bytes.
func feedOf(ctx context.Context, s sent) (*feed, error) {
	chunks, err := s.chunks()
	if err != nil {
		return nil, err
	}
	f := &feed{ctx: ctx, asked: make(chan struct{}), next: make(chan []byte, len(chunks)), end: io.EOF}
	for _, chunk := range chunks {
		f.next <- chunk
	}
	if s.End == "error" {
		f.end = errBroke
	}
	close(f.next)
	return f, nil
}

func (f *feed) Read(p []byte) (int, error) {
	f.once.Do(func() { close(f.asked) })
	for len(f.left) == 0 {
		select {
		case chunk, more := <-f.next:
			if !more {
				return 0, f.end
			}
			f.left = chunk
		case <-f.ctx.Done():
			return 0, f.ctx.Err()
		}
	}
	n := copy(p, f.left)
	f.left = f.left[n:]
	return n, nil
}
