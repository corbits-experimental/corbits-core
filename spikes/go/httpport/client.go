// Package httpport reaches the log store, lease and inbox ports, and work
// claims, through a server of the protocol's HTTP binding,
// such as the hub.
package httpport

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"intx/event"
	"intx/port"
)

// Client is every port the binding serves, over one base URL and token.
type Client struct {
	base  string
	token string
	codec *event.Codec
	http  *http.Client
}

// Options make a Client. Insecure lets the token travel over plain http to
// a host that is not loopback. TLS is net/http's: a CA or a pinned key
// would be set on HTTP's transport.
type Options struct {
	BaseURL  string
	Token    string
	Insecure bool
	Codec    *event.Codec
	HTTP     *http.Client // http.DefaultClient unless given
}

// New makes a client, refusing before any request an endpoint its token
// may not be sent to. The rule admits ws and wss, but this client speaks
// HTTP only, so it refuses them itself.
func New(o Options) (*Client, error) {
	if refusal := EndpointRefusal(o.BaseURL, EndpointOptions{Insecure: o.Insecure}); refusal != nil {
		return nil, errors.New(refusal.Message)
	}
	if strings.HasPrefix(o.BaseURL, "ws") {
		return nil, errors.New("this client speaks HTTP only: give an http or https endpoint, not ws or wss")
	}
	httpc := o.HTTP
	if httpc == nil {
		httpc = http.DefaultClient
	}
	return &Client{base: strings.TrimRight(o.BaseURL, "/"), token: o.Token, codec: o.Codec, http: httpc}, nil
}

// StatusError is a non-2xx answer. It names the route and the status,
// never the token or the body.
type StatusError struct {
	Route  string
	Status int
	Detail string // the Problem's detail, when the server sent one
}

func (e *StatusError) Error() string {
	if e.Detail != "" {
		return fmt.Sprintf("%s answered %d: %s", e.Route, e.Status, e.Detail)
	}
	return fmt.Sprintf("%s answered %d", e.Route, e.Status)
}

// post sends body as JSON to route and decodes a 2xx answer into out,
// which may be nil for a 204.
func (c *Client) post(ctx context.Context, route string, body, out any) error {
	payload, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base+route, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+c.token)
	res, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		return err
	}
	switch {
	case res.StatusCode == 499: // the hub's answer to a call its caller aborted
		return context.Canceled
	case res.StatusCode < 200 || res.StatusCode > 299:
		var problem struct {
			Detail string `json:"detail"`
		}
		_ = json.Unmarshal(raw, &problem)
		return &StatusError{Route: route, Status: res.StatusCode, Detail: problem.Detail}
	case out == nil:
		return nil
	}
	return json.Unmarshal(raw, out)
}

func (c *Client) Append(ctx context.Context, req port.AppendRequest) (port.AppendResult, error) {
	var out port.AppendResult
	return out, c.post(ctx, "/ports/log-store/append", req, &out)
}

// Read parses every event closed, so an event of an unknown format or
// with an unknown key is refused here, as the executor needs.
func (c *Client) Read(ctx context.Context, req port.ReadRequest) ([]event.Event, error) {
	var raws []json.RawMessage
	if err := c.post(ctx, "/ports/log-store/read", req, &raws); err != nil {
		return nil, err
	}
	events := make([]event.Event, len(raws))
	for i, raw := range raws {
		e, err := c.codec.ParseEvent(raw)
		if err != nil {
			return nil, err
		}
		events[i] = e
	}
	return events, nil
}

func (c *Client) Head(ctx context.Context, req port.HeadRequest) (int64, error) {
	var head int64
	return head, c.post(ctx, "/ports/log-store/head", req, &head)
}

func (c *Client) Acquire(ctx context.Context, req port.AcquireRequest) (port.AcquireResult, error) {
	var out port.AcquireResult
	return out, c.post(ctx, "/ports/lease/acquire", req, &out)
}

func (c *Client) Renew(ctx context.Context, req port.RenewRequest) (port.RenewResult, error) {
	var out port.RenewResult
	return out, c.post(ctx, "/ports/lease/renew", req, &out)
}

func (c *Client) Release(ctx context.Context, req port.ReleaseRequest) (port.ReleaseResult, error) {
	var out port.ReleaseResult
	return out, c.post(ctx, "/ports/lease/release", req, &out)
}

func (c *Client) Pull(ctx context.Context, req port.PullRequest) ([]port.NewInput, error) {
	var raws []json.RawMessage
	if err := c.post(ctx, "/ports/inbox/pull", req, &raws); err != nil {
		return nil, err
	}
	inputs := make([]port.NewInput, len(raws))
	for i, raw := range raws {
		// The executor checks each: one that is no input it records refused.
		if err := json.Unmarshal(raw, &inputs[i]); err != nil {
			return nil, err
		}
	}
	return inputs, nil
}

func (c *Client) Ack(ctx context.Context, req port.AckRequest) error {
	return c.post(ctx, "/ports/inbox/ack", req, nil)
}

// DirectorID names a director an executor holds.
type DirectorID struct {
	Ref  string `json:"ref"`
	Hash string `json:"hash"`
}

// ClaimRequest asks a server for work. It names no
// executor: the caller's credential does.
type ClaimRequest struct {
	Max       int          `json:"max"`
	Directors []DirectorID `json:"directors,omitzero"`
	Previous  []DirectorID `json:"previous,omitzero"`
	Format    int          `json:"format"`
}

// Claimed is a claim's answer: the runs offered, which are advice.
type Claimed struct {
	RunIDs []string `json:"runIds"`
}

func (c *Client) Claim(ctx context.Context, req ClaimRequest) (Claimed, error) {
	var out Claimed
	return out, c.post(ctx, "/work/claim", req, &out)
}

// ExecutorIdentity is work.identity's answer: the caller's credential as
// the server holds it. ExecutorID is the id it acquires and appends as;
// the rest this worker does not read.
type ExecutorIdentity struct {
	ExecutorID string `json:"executorId"`
}

// Identity asks who the caller's credential is, once, before it claims.
func (c *Client) Identity(ctx context.Context) (ExecutorIdentity, error) {
	var out ExecutorIdentity
	return out, c.post(ctx, "/work/identity", struct{}{}, &out)
}

// Codec is the codec the client parses events with.
func (c *Client) Codec() *event.Codec { return c.codec }
