package executor

import (
	"encoding/json"
	"fmt"
	"slices"

	"intx/event"
	"intx/port"
	"intx/state"
)

// Hydrate turns an intent's issued input into what its port receives:
// inference.complete is sent the conversation it names,
// isolation.deliver the envelope it names by hash, and every other op its
// input as issued.
func Hydrate(op string, issued json.RawMessage, conv []state.Entry, envelope func(hash string) (string, bool)) (json.RawMessage, *event.Failure) {
	var (
		input any
		err   error
	)
	switch op {
	case "inference.complete":
		input, err = hydrateInference(issued, conv)
	case "isolation.deliver":
		var in port.DeliverIssued
		if err = json.Unmarshal(issued, &in); err != nil {
			break
		}
		sealed, ok := envelope(in.EnvelopeHash)
		if !ok {
			return nil, &event.Failure{Code: "envelope-lost", Retryable: new(true), Message: fmt.Sprintf(
				"isolation.deliver names envelope %s, which this executor does not hold: seal again", in.EnvelopeHash)}
		}
		input = port.DeliverInput{SidecarID: in.SidecarID, Name: in.Name, Envelope: sealed}
	default:
		return issued, nil
	}
	var raw json.RawMessage
	if err == nil {
		raw, err = json.Marshal(input)
	}
	if err != nil {
		return nil, &event.Failure{Code: "port-error", Message: fmt.Sprintf("%s: %v", op, err)}
	}
	return raw, nil
}

// hydrateInference sends the first Conversation entries of the run's
// conversation as of the intent, then the issued turns, with consecutive
// user turns sent as one whose tool_result blocks come first (§4.4).
func hydrateInference(issued json.RawMessage, conv []state.Entry) (port.InferenceInput, error) {
	var in port.InferenceIssued
	if err := json.Unmarshal(issued, &in); err != nil {
		return port.InferenceInput{}, err
	}
	n := 0
	if in.Conversation != nil {
		n = *in.Conversation
	}
	if n > len(conv) {
		return port.InferenceInput{}, fmt.Errorf("inference.complete names %d conversation entries, and the run holds %d", n, len(conv))
	}
	turns := make([]event.Turn, 0, n+len(in.Turns))
	for _, entry := range conv[:n] {
		turns = append(turns, entry.Turn)
	}
	return port.InferenceInput{Source: in.Source, Turns: mergeUserTurns(append(turns, in.Turns...)), Tools: in.Tools, Options: in.Options}, nil
}

func mergeUserTurns(turns []event.Turn) []event.Turn {
	out := make([]event.Turn, 0, len(turns))
	for _, t := range turns {
		last := len(out) - 1
		if last < 0 || t.Role != "user" || out[last].Role != "user" {
			out = append(out, t)
			continue
		}
		var results, rest []event.Block
		for _, b := range slices.Concat(out[last].Content, t.Content) {
			if b.Type() == "tool_result" {
				results = append(results, b)
			} else {
				rest = append(rest, b)
			}
		}
		out[last].Content = append(results, rest...)
	}
	return out
}
