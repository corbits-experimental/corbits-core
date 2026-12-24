package event

import (
	"encoding/json"
	"strings"
	"unicode"

	"intx/jsonv"
)

// Ref names a value outside the event that carries it (§3.7).
type Ref struct {
	Ref string `json:"ref"`
}

// TextRef and JSONRef build inline refs.
func TextRef(text string) Ref { return Ref{Ref: "text:" + text} }

func JSONRef(v any) (Ref, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return Ref{}, err
	}
	return Ref{Ref: "json:" + string(b)}, nil
}

// Failure is the protocol's one error shape. Pointer fields are optional
// keys whose zero value is a legal value, so absent stays absent. Rule is
// the id of the transition rule a refusal broke.
type Failure struct {
	Message      string   `json:"message"`
	Code         string   `json:"code,omitzero"`
	Rule         string   `json:"rule,omitzero"`
	Retryable    *bool    `json:"retryable,omitzero"`
	RetryAfterMs *float64 `json:"retryAfterMs,omitzero"`
}

func (f Failure) Error() string {
	if f.Code == "" {
		return f.Message
	}
	return f.Code + ": " + f.Message
}

// Trigger is what started a run; its payload is an open slot.
type Trigger struct {
	Type    string          `json:"type"`
	Payload json.RawMessage `json:"payload"`
}

// Turn is one turn of a conversation (§4.11).
type Turn struct {
	Role    string  `json:"role"`
	Content []Block `json:"content"`
	Model   *string `json:"model,omitzero"`
	At      string  `json:"at"`
}

// Block is one content block, kept as written: the kernel reads a block's
// type and, for the words a person reads, its text; the schema checks the
// rest.
type Block json.RawMessage

func (b Block) MarshalJSON() ([]byte, error) { return json.RawMessage(b).MarshalJSON() }

func (b *Block) UnmarshalJSON(data []byte) error {
	*b = append((*b)[:0], data...)
	return nil
}

type blockHead struct {
	Type      string          `json:"type"`
	Text      string          `json:"text"`
	Reason    string          `json:"reason"`
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Arguments json.RawMessage `json:"arguments"`
	CallID    string          `json:"callId"`
	Block     string          `json:"blockReason"`
}

func (b Block) head() blockHead {
	var h blockHead
	_ = json.Unmarshal(b, &h)
	return h
}

// Type is the block's discriminator.
func (b Block) Type() string { return b.head().Type }

// Text is the words a person reads in the block (§6 textOf), or "".
func (b Block) Text() string {
	h := b.head()
	switch h.Type {
	case "text":
		return h.Text
	case "refusal":
		return h.Reason
	case "safety_rating":
		return h.Block
	}
	return ""
}

// ToolCall returns the call a tool_call block asks for.
func (b Block) ToolCall() (ToolCall, bool) {
	h := b.head()
	if h.Type != "tool_call" {
		return ToolCall{}, false
	}
	return ToolCall{ID: h.ID, Name: h.Name, Arguments: h.Arguments}, true
}

// TextBlock builds a text block.
func TextBlock(text string) Block {
	b, _ := json.Marshal(struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}{"text", text})
	return b
}

// ToolResultBlock builds a tool_result block from text content.
func ToolResultBlock(callID, text string) Block {
	b, _ := json.Marshal(struct {
		Type    string  `json:"type"`
		CallID  string  `json:"callId"`
		Content []Block `json:"content"`
	}{"tool_result", callID, []Block{TextBlock(text)}})
	return b
}

// isBlank says whether ECMAScript's trim takes a character off: it does a
// byte order mark, which Go's does not, and not U+0085, which Go's does.
func isBlank(r rune) bool {
	return '\t' <= r && r <= '\r' || r == '\u2028' || r == '\u2029' || r == '\ufeff' || unicode.Is(unicode.Zs, r)
}

// TextOf joins the words a person reads in blocks, and trims the whole.
func TextOf(blocks []Block) string {
	var parts []string
	for _, b := range blocks {
		if t := b.Text(); t != "" {
			parts = append(parts, t)
		}
	}
	return strings.TrimFunc(strings.Join(parts, "\n"), isBlank)
}

// ContentText is the text of a tool's content: a string as it is, blocks, or
// any other value as its canonical JSON.
func ContentText(raw json.RawMessage) string {
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return text
	}
	var blocks []Block
	if json.Unmarshal(raw, &blocks) == nil {
		return TextOf(blocks)
	}
	v, err := jsonv.Decode(raw)
	if err != nil {
		return string(raw)
	}
	return string(jsonv.Canonical(v))
}

// ToolCall is a call of tool Name; Arguments is an open slot.
type ToolCall struct {
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Arguments json.RawMessage `json:"arguments"`
}

// ToolDefinition is a tool as the model sees it.
type ToolDefinition struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	InputSchema json.RawMessage `json:"inputSchema"`
}

// TokenUsage is normative (§4.4). Its counts are JSON numbers, not
// integers: an adapter may report what a provider bills in fractions.
type TokenUsage struct {
	Input      float64 `json:"input"`
	Output     float64 `json:"output"`
	CacheRead  float64 `json:"cacheRead"`
	CacheWrite float64 `json:"cacheWrite"`
	Thinking   float64 `json:"thinking"`
}

// Add sums two usages.
func (u TokenUsage) Add(o TokenUsage) TokenUsage {
	return TokenUsage{
		Input: u.Input + o.Input, Output: u.Output + o.Output,
		CacheRead: u.CacheRead + o.CacheRead, CacheWrite: u.CacheWrite + o.CacheWrite,
		Thinking: u.Thinking + o.Thinking,
	}
}

// InferenceSourceRef names an inference adapter and model.
type InferenceSourceRef struct {
	SourceID string  `json:"sourceId"`
	Model    *string `json:"model,omitzero"`
}

// SourceUsage is what one source and model spent.
type SourceUsage struct {
	SourceID string     `json:"sourceId"`
	Model    *string    `json:"model,omitzero"`
	Usage    TokenUsage `json:"usage"`
}

// GateAnswer answers a gate (§3.3); Content is a ResultContent.
type GateAnswer struct {
	Decision  string          `json:"decision,omitzero"`
	Content   json.RawMessage `json:"content,omitzero"`
	Reason    *string         `json:"reason,omitzero"`
	Principal string          `json:"principal,omitzero"`
	Sigs      []Proof         `json:"sigs,omitzero"`
}

// ModuleRef declares a module a director carries.
type ModuleRef struct {
	Name    string `json:"name"`
	Version int    `json:"version"`
}

// Proof is a key's signature (§2.4).
type Proof struct {
	Key string `json:"key"`
	Sig string `json:"sig"`
}

// BlobEntry names a value an event holds in the run's blobs (§3.7): with
// MediaType, bytes its payload names by descriptor, which stay in place.
type BlobEntry struct {
	Path      string `json:"path"`
	Blob      string `json:"blob"`
	Size      int64  `json:"size"`
	MediaType string `json:"mediaType,omitzero"`
}

// Value is what a ref holds: the text of a text: ref, the JSON of a json:
// ref; ok is false for a ref that is neither, or not the JSON it says.
func (r Ref) Value() (value json.RawMessage, ok bool) {
	if text, found := strings.CutPrefix(r.Ref, "text:"); found {
		b, _ := json.Marshal(text)
		return b, true
	}
	raw, found := strings.CutPrefix(r.Ref, "json:")
	if !found || !json.Valid([]byte(raw)) {
		return nil, false
	}
	return json.RawMessage(raw), true
}

// Shown is what a reader is shown for a ref: its value, or for a ref that
// has none the ref itself.
func (r Ref) Shown() json.RawMessage {
	if value, ok := r.Value(); ok {
		return value
	}
	b, _ := json.Marshal(r.Ref)
	return b
}
