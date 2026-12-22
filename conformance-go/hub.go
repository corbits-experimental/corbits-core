package main

// The HTTP target for the conversations of port hub (stepped rows under
// hub/, schema stepped-row.schema.json): this runner speaks HTTP to the
// hub itself, at the base URL the control channel answers, and asks the
// control channel (tests/hub/src/conversations/control.ts is the
// TypeScript hub's) only for what HTTP cannot do: a fresh hub, its
// configuration, its clock, its stores past the door. A row's calls come
// through call, whose outcome is the stepped testee's: an answer, a
// refusal by its code, or unsupported (stephub.go plays them).

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
)

// The binding's codes by status and error word: the node's own (the
// operator's problemOf table) and the hub's.
var hubCodes = map[string]string{
	"400 bad request": "invalid-request", "404 no such run": "no-such-run",
	"404 not found": "not-found", "403 denied": "denied",
	"409 run ended": "run-ended", "409 run exists": "run-exists",
	"410 run deleted": "run-deleted", "409 run busy": "run-busy",
	"409 unknown module": "unknown-module", "409 unsupported format": "unsupported-format",
	"413 too large": "too-large", "409 run live": "run-live",
	"409 value in use": "value-in-use", "409 values inline": "values-inline",
	"409 run erased": "run-erased", "409 blob not held": "blob-not-held",
	"409 run closed":   "run-closed",
	"401 unauthorized": "unauthorized", "403 forbidden": "forbidden",
	"403 not-this-executor": "not-this-executor", "404 no such blob": "no-such-blob",
	"404 no such view": "no-such-view", "404 unknown operation": "unknown-operation",
	"409 invalid transition": "invalid-transition", "409 lease lost": "lease-lost",
	"409 unfit": "unfit", "500 internal error": "internal-error",
}

type hubTarget struct {
	// The control channel answers one request at a time.
	mu      sync.Mutex
	control *testee
	// Every hub process's base, the first the default.
	bases  []string
	tokens map[string]string
}

func startHub(command string) (*hubTarget, error) {
	control, err := startTestee(command)
	if err != nil {
		return nil, err
	}
	return &hubTarget{control: control}, nil
}

// ask sends one control request and answers its `ok`, as JSON text.
func (h *hubTarget) ask(request map[string]any) (json.RawMessage, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r, err := h.control.ask(request)
	if err != nil {
		return nil, err
	}
	if r.OK == nil {
		return nil, fmt.Errorf("control %v failed", request["op"])
	}
	return r.OK, nil
}

func (h *hubTarget) opened(ok json.RawMessage, err error) error {
	if err != nil {
		return err
	}
	var got struct {
		Base   string            `json:"base"`
		Bases  []string          `json:"bases"`
		Tokens map[string]string `json:"tokens"`
	}
	err = json.Unmarshal(ok, &got)
	h.bases, h.tokens = got.Bases, got.Tokens
	if len(h.bases) == 0 {
		h.bases = []string{got.Base}
	}
	return err
}

// open starts a fresh hub at clock (the default start when empty).
func (h *hubTarget) open(clock string) error {
	request := map[string]any{"op": "open"}
	if clock != "" {
		request["clock"] = clock
	}
	return h.opened(h.ask(request))
}

func (h *hubTarget) advance(ms float64) error {
	_, err := h.ask(map[string]any{"op": "advance", "ms": ms})
	return err
}

// stop stops the hub open now; the control channel stays for the next.
func (h *hubTarget) stop() error {
	_, err := h.ask(map[string]any{"op": "close"})
	return err
}

func (h *hubTarget) close() {
	_ = h.stop()
	h.control.close()
}

func answered(v any) outcome { return outcome{kind: "answer", answer: v} }

func unsupported(err error) outcome { return outcome{kind: "unsupported", unsupported: err.Error()} }

// call plays one call of port hub, `with` as the row resolved it; body is
// a request's or a stored blob's raw bytes, if the step gives any.
func (h *hubTarget) call(ctx context.Context, op string, with any, body []byte) outcome {
	asked, _ := with.(*object)
	if asked == nil {
		asked = newObject()
	}
	var ok json.RawMessage
	var err error
	switch op {
	case "configure":
		err = h.opened(h.ask(map[string]any{"op": "configure", "with": plain(with)}))
		ok = json.RawMessage("null")
	case "request":
		return h.request(ctx, asked, body)
	case "revoke":
		ok, err = h.ask(map[string]any{"op": "revoke", "name": plain(asked.at("name"))})
	case "store-calls":
		ok, err = h.ask(map[string]any{"op": "store-calls"})
	default:
		request := map[string]any{"op": "store", "call": op, "with": plain(with)}
		if body != nil {
			request["bytes"] = base64.StdEncoding.EncodeToString(body)
		}
		ok, err = h.ask(request)
	}
	if err != nil {
		return unsupported(err)
	}
	value, err := parseJS(ok)
	if err != nil {
		return unsupported(err)
	}
	return answered(value)
}

// componentEscape is JavaScript's encodeURIComponent.
func componentEscape(s string) string {
	return strings.NewReplacer("+", "%20", "%21", "!", "%27", "'", "%28", "(", "%29", ")", "%2A", "*").Replace(url.QueryEscape(s))
}

// pathOf joins a path's parts: literal text and values by turns, each
// value one encoded segment.
func pathOf(p any) string {
	parts, ok := p.([]any)
	if !ok {
		return jsString(p)
	}
	var b strings.Builder
	for i, part := range parts {
		s := jsString(part)
		if i%2 == 1 {
			s = componentEscape(s)
		}
		b.WriteString(s)
	}
	return b.String()
}

func (h *hubTarget) authorization(asked *object) string {
	if token, ok := asked.at("token").(string); ok {
		return "Bearer " + token
	}
	as := asked.at("as")
	if as == absent {
		as = "operator"
	}
	name, ok := as.(string)
	if !ok {
		return ""
	}
	token := h.tokens[name]
	if token == "" {
		token = name + "-token-0123456789abcdef"
	}
	if asked.at("present") == "sha256" {
		sum := sha256.Sum256([]byte(token))
		token = "sha256-" + hex.EncodeToString(sum[:])
	}
	return "Bearer " + token
}

// byteString is a header value as fetch sends it: each code point a byte
// (a ByteString), so a token of Latin-1 letters reaches the hub as the
// TypeScript runner's does; a value with a wider one is sent as it is.
func byteString(s string) string {
	out := make([]byte, 0, len(s))
	for _, r := range s {
		if r > 0xff {
			return s
		}
		out = append(out, byte(r))
	}
	return string(out)
}

func (h *hubTarget) send(ctx context.Context, asked *object, body []byte) (*http.Response, error) {
	jsonBody := body == nil && asked.at("body") != absent
	if jsonBody {
		body = []byte(text(asked.at("body")))
	}
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
		if asked.at("chunked") == true {
			// A reader of no known length is sent chunked, stating no size.
			reader = io.MultiReader(reader)
		}
	}
	base := h.bases[0]
	if via, ok := asked.at("via").(float64); ok && via >= 1 && int(via) <= len(h.bases) {
		base = h.bases[int(via)-1]
	}
	req, err := http.NewRequestWithContext(ctx, jsString(asked.at("method")), base+pathOf(asked.at("path")), reader)
	if err != nil {
		return nil, err
	}
	if headers, ok := asked.at("headers").(*object); ok {
		for _, k := range headers.keys() {
			req.Header.Set(k, byteString(jsString(headers.at(k))))
		}
	}
	if jsonBody && req.Header.Get("content-type") == "" {
		req.Header.Set("content-type", "application/json")
	}
	if auth := h.authorization(asked); auth != "" {
		req.Header.Set("authorization", byteString(auth))
	}
	return http.DefaultClient.Do(req)
}

// problemCode is a problem's code: the binding's or the hub's, by its
// status and error word; a pairing in neither table is "unpaired".
func problemCode(status int, parsed any) string {
	problem, ok := parsed.(*object)
	if !ok || status < 400 {
		return ""
	}
	word, ok := problem.at("error").(string)
	if !ok {
		return ""
	}
	if code := hubCodes[fmt.Sprintf("%d %s", status, word)]; code != "" {
		return code
	}
	return "unpaired"
}

// shownHeaders are the headers of an answer a row may look at, those the
// binding fixes.
func shownHeaders(h http.Header) *object {
	shown := newObject()
	for _, name := range []string{"content-type", "content-length", "cache-control", "x-content-type-options", "corbits-blob-size"} {
		if value := h.Get(name); value != "" {
			shown.set(name, value)
		}
	}
	return shown
}

// request makes one HTTP request and answers it as hub-testee.ts does: a
// success as {status, body}, a problem refused by its code, and every
// status as {status, headers, body, text, code?} when the request is raw.
func (h *hubTarget) request(ctx context.Context, asked *object, body []byte) outcome {
	res, err := h.send(ctx, asked, body)
	if err != nil {
		if ctx.Err() != nil {
			return outcome{kind: "refused", refused: []string{"aborted"}}
		}
		return unsupported(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	var parsed any
	if len(raw) > 0 {
		if parsed, err = parseJS(raw); err != nil {
			parsed = string(raw)
		}
	}
	status := res.StatusCode
	code := problemCode(status, parsed)
	if asked.at("raw") == true {
		answer := obj("status", float64(status), "headers", shownHeaders(res.Header), "body", parsed, "text", string(raw))
		if code != "" {
			answer.set("code", code)
		}
		return answered(answer)
	}
	switch {
	case code != "":
		return outcome{kind: "refused", refused: []string{code}}
	case status >= 400:
		return outcome{kind: "refused", refused: []string{"no-problem"}}
	}
	return answered(obj("status", float64(status), "body", parsed))
}
