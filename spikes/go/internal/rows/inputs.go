package rows

import (
	"encoding/json"

	"intx/event"
	"intx/executor"
	"intx/node"
	"intx/port"
	"intx/state"
)

func accepted(in port.NewInput, f *event.Failure) (any, error) {
	if f != nil {
		return refused(f.Code), nil
	}
	return map[string]any{"input": in}, nil
}

type inputGiven struct {
	Run       *log            `json:"run"`
	Input     json.RawMessage `json:"input"`
	GateID    string          `json:"gateId"`
	InputID   string          `json:"inputId"`
	Answer    json.RawMessage `json:"answer"`
	Reason    string          `json:"reason"`
	Principal string          `json:"principal"`
}

// input answers a push made of what a row gives and its run's state.
func (r *Rows) input(push func(s *state.Run, given inputGiven) (port.NewInput, *event.Failure)) func(json.RawMessage) (any, error) {
	return on(func(given inputGiven) (any, error) {
		s, err := r.fold(given.Run)
		if err != nil {
			return nil, err
		}
		return accepted(push(s, given))
	})
}

type opGiven struct {
	Port      string            `json:"port"`
	Op        string            `json:"op"`
	Issued    json.RawMessage   `json:"issued"`
	Output    json.RawMessage   `json:"output"`
	Run       *log              `json:"run"`
	Envelopes map[string]string `json:"envelopes"`
}

func (r *Rows) hydrate(given opGiven) (any, error) {
	s, err := r.fold(given.Run)
	if err != nil {
		return nil, err
	}
	input, failure := executor.Hydrate(given.Port+"."+given.Op, given.Issued, s.Conversation, func(hash string) (string, bool) {
		envelope, ok := given.Envelopes[hash]
		return envelope, ok
	})
	if failure != nil {
		retryable := failure.Retryable != nil && *failure.Retryable
		return struct {
			Refused
			Retryable bool `json:"retryable"`
		}{refused(failure.Code), retryable}, nil
	}
	return map[string]any{"input": input}, nil
}

func (r *Rows) context(given struct {
	Run      log    `json:"run"`
	IntentID string `json:"intentId"`
}) (any, error) {
	s, err := r.fold(&given.Run)
	return executor.ContextOf(s, given.IntentID), err
}

func refValue(given struct{ Ref *string }) any {
	if given.Ref == nil {
		return map[string]any{"value": nil}
	}
	ref := event.Ref{Ref: *given.Ref}
	if value, ok := ref.Value(); ok {
		return map[string]any{"read": value, "value": ref.Shown()}
	}
	return map[string]any{"unread": true, "value": ref.Shown()}
}

func refOf(raw json.RawMessage) (any, error) {
	return valueOf(raw, func(v any) (any, error) {
		given := v.(map[string]any)
		if text, ok := given["text"].(string); ok {
			return event.TextRef(text), nil
		}
		return event.JSONRef(given["json"])
	})
}

func (r *Rows) inputs() map[string]func(json.RawMessage) (any, error) {
	return map[string]func(json.RawMessage) (any, error){
		"input.accept": r.input(func(s *state.Run, given inputGiven) (port.NewInput, *event.Failure) {
			return node.AcceptInput(r.codec, s, given.Input)
		}),
		"input.answer": r.input(func(s *state.Run, given inputGiven) (port.NewInput, *event.Failure) {
			return node.AnswerInput(r.codec, s, given.GateID, given.InputID, given.Answer)
		}),
		"input.cancel": r.input(func(s *state.Run, given inputGiven) (port.NewInput, *event.Failure) {
			return node.CancelInput(r.codec, s, given.InputID, given.Reason, given.Principal)
		}),
		"input.parse": total(func(given struct{ Value json.RawMessage }) any {
			_, err := port.ParseInput(r.codec, given.Value)
			return verdict(err == nil, "shape")
		}),
		"shape.parse": total(func(given struct {
			Shape string
			Value json.RawMessage
		}) any {
			return verdict(r.codec.CheckValue(given.Shape, given.Value) == nil, "shape")
		}),
		"port.hydrate": on(r.hydrate),
		"port.context": on(r.context),
		"port.redact": total(func(given opGiven) any {
			recorded, _ := executor.Redact(given.Port+"."+given.Op, given.Output)
			return recorded
		}),
		"port.transient": total(func(given opGiven) any {
			if _, sealed := executor.Redact(given.Port+"."+given.Op, given.Output); sealed != nil {
				return map[string]any{"envelopes": [][]string{{sealed.EnvelopeHash, sealed.Envelope}}}
			}
			return map[string]any{}
		}),
		"port.envelope-hash": total(func(given struct{ Envelope string }) any { return event.EnvelopeHash(given.Envelope) }),
		"value.ref":          total(refValue),
		"value.ref-of":       refOf,
	}
}
