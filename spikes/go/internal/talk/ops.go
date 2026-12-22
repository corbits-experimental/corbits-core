package talk

import (
	"context"
	"encoding/json"
	"io"

	"intx/crypt"
	"intx/event"
	"intx/payload"
	"intx/port"
)

// op makes one call on an open port. Its answer is written as JSON.
type op func(ctx context.Context, req json.RawMessage, content io.Reader) (any, error)

// shaped is an op whose request must have the shape def names.
func shaped[Req any](c *event.Codec, def string, f func(ctx context.Context, req Req) (any, error)) op {
	return func(ctx context.Context, raw json.RawMessage, _ io.Reader) (any, error) {
		var req Req
		if err := c.CheckValue(def, raw); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(raw, &req); err != nil {
			return nil, err
		}
		return f(ctx, req)
	}
}

// answering is a port's method as an op answers.
func answering[Req, Out any](f func(context.Context, Req) (Out, error)) func(context.Context, Req) (any, error) {
	return func(ctx context.Context, req Req) (any, error) { return f(ctx, req) }
}

// silent is a port's method that answers nothing.
func silent[Req any](f func(context.Context, Req) error) func(context.Context, Req) (any, error) {
	return func(ctx context.Context, req Req) (any, error) { return nil, f(ctx, req) }
}

func listening(f func(context.Context) error) op {
	return func(ctx context.Context, _ json.RawMessage, _ io.Reader) (any, error) { return nil, f(ctx) }
}

func logStoreOps(c *event.Codec, s port.LogStore) map[string]op {
	return map[string]op{
		"append": func(ctx context.Context, raw json.RawMessage, _ io.Reader) (any, error) {
			req, err := payload.ParseAppend(c, raw)
			if err != nil {
				return nil, err
			}
			return s.Append(ctx, req)
		},
		"read":      shaped(c, "ReadRequest", answering(s.Read)),
		"head":      shaped(c, "HeadRequest", answering(s.Head)),
		"list-runs": shaped(c, "ListRunsRequest", answering(s.ListRuns)),
		"delete":    shaped(c, "DeleteRunRequest", silent(s.Delete)),
	}
}

func leaseOps(c *event.Codec, l port.Lease) map[string]op {
	return map[string]op{
		"acquire":   shaped(c, "AcquireRequest", answering(l.Acquire)),
		"renew":     shaped(c, "RenewRequest", answering(l.Renew)),
		"release":   shaped(c, "ReleaseRequest", answering(l.Release)),
		"abandoned": shaped(c, "AbandonedRequest", answering(l.Abandoned)),
		"holder":    shaped(c, "HolderRequest", answering(l.Holder)),
		"listen":    listening(l.Listen),
	}
}

func inboxOps(c *event.Codec, in port.Inbox) map[string]op {
	return map[string]op{
		"push":    shaped(c, "PushRequest", answering(in.Push)),
		"pull":    shaped(c, "PullRequest", answering(in.Pull)),
		"ack":     shaped(c, "AckRequest", silent(in.Ack)),
		"waiting": shaped(c, "WaitingRequest", answering(in.Waiting)),
		"listen":  listening(in.Listen),
		"delete":  shaped(c, "DeleteRunRequest", silent(in.Delete)),
		"close":   shaped(c, "DeleteRunRequest", silent(in.Close)),
	}
}

func blobsOps(c *event.Codec, b port.Blobs) map[string]op {
	return map[string]op{
		"put": func(ctx context.Context, raw json.RawMessage, content io.Reader) (any, error) {
			put := func(ctx context.Context, req port.PutBlobRequest) (any, error) {
				req.Bytes = content
				return b.Put(ctx, req)
			}
			return shaped(c, "PutBlobRequestHead", put)(ctx, raw, nil)
		},
		"get": shaped(c, "GetBlobRequest", func(ctx context.Context, req port.GetBlobRequest) (any, error) {
			body, err := b.Get(ctx, req)
			if err != nil || body == nil {
				return nil, err
			}
			content, err := io.ReadAll(body.Bytes)
			return map[string]any{"size": body.Size, "bytes": encoded(content)}, err
		}),
		"stat":   shaped(c, "StatBlobsRequest", answering(b.Stat)),
		"delete": shaped(c, "DeleteBlobsRequest", silent(b.Delete)),
		"close":  shaped(c, "DeleteRunRequest", silent(b.Close)),
	}
}

// secret is a crypto call's request: each call names some of these.
type secret struct {
	PublicKey          string `json:"publicKey"`
	PrivateKey         string `json:"privateKey"`
	RecipientPublicKey string `json:"recipientPublicKey"`
	Envelope           string `json:"envelope"`
	AAD                string `json:"aad"`
	Content            struct{ Base64 []byte }
	Signature          struct{ Base64 []byte }
	Plaintext          struct{ Base64 []byte }
}

func crypto(f func(req secret) (any, error)) op {
	return func(ctx context.Context, raw json.RawMessage, _ io.Reader) (any, error) {
		var req secret
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &req); err != nil {
				return nil, err
			}
		}
		return f(req)
	}
}

func bytesOr(b []byte, err error) (any, error) {
	if err != nil {
		return nil, err
	}
	return encoded(b), nil
}

var cryptoOps = map[string]op{
	"generate-signing-key-pair": crypto(func(secret) (any, error) { return crypt.SigningKeys() }),
	"generate-sealing-key-pair": crypto(func(secret) (any, error) { return crypt.SealingKeys() }),
	"sign":                      crypto(func(r secret) (any, error) { return bytesOr(crypt.Sign(r.PrivateKey, r.Content.Base64)) }),
	"verify": crypto(func(r secret) (any, error) {
		return crypt.Verify(r.PublicKey, r.Content.Base64, r.Signature.Base64)
	}),
	"seal": crypto(func(r secret) (any, error) { return crypt.Seal(r.RecipientPublicKey, r.Plaintext.Base64, r.AAD) }),
	"open": crypto(func(r secret) (any, error) { return bytesOr(crypt.Open(r.PrivateKey, r.Envelope, r.AAD)) }),
}
