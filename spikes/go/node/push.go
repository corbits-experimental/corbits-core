package node

import (
	"context"
	"maps"
	"slices"

	"intx/event"
	"intx/jsonv"
	"intx/payload"
	"intx/port"
	"intx/state"
)

// Accept decides whether a run takes an input, from the run's state.
type Accept func(s *state.Run) (port.NewInput, *event.Failure)

// queuedAnswers is the most inputs read to find an answer already queued.
const queuedAnswers = 100

// PushInput brings a run an input accept takes, under principal, and
// answers it as queued. What it put into the run's blobs it takes back when
// the inbox refuses the input.
func (n Node) PushInput(ctx context.Context, runID string, accept Accept, principal string) (port.NewInput, *event.Failure, error) {
	none := port.NewInput{}
	if refused := checkRunID(runID); refused != nil {
		return none, refused, nil
	}
	s, err := n.State(ctx, runID)
	if err != nil {
		return none, nil, err
	}
	if s.Head == 0 || s.Status.Erased != "" {
		return none, noSuchRun(runID), nil
	}
	in, refused := accept(s)
	if refused != nil {
		return none, refused, nil
	}
	if refused, err := n.answeredAlready(ctx, runID, in); err != nil || refused != nil {
		return none, refused, err
	}
	given := signedBy(payload.OfInput(in), principal)
	stored, refused, err := n.spill(ctx, n.Stores.Blobs, runID, given, EnvelopeBytes)
	if isClosed(err) {
		return none, noSuchRun(runID), nil
	}
	if err != nil || refused != nil {
		return none, refused, err
	}
	if in, err = inputOf(stored); err != nil {
		return none, nil, err
	}
	pushed, err := n.Stores.Inbox.Push(ctx, port.PushRequest{RunID: runID, Input: in})
	if err != nil || pushed.OK {
		return in, nil, err
	}
	if err := n.takeBack(ctx, runID, given, stored); err != nil {
		return none, nil, err
	}
	if pushed.Error.Code == "run-closed" {
		return none, noSuchRun(runID), nil
	}
	return none, pushed.Error, nil
}

// answeredAlready refuses a second answer to a gate while the first waits.
func (n Node) answeredAlready(ctx context.Context, runID string, in port.NewInput) (*event.Failure, error) {
	answer, ok := in.Data.(event.InputAnswerData)
	if !ok {
		return nil, nil
	}
	queued, err := n.Stores.Inbox.Pull(ctx, port.PullRequest{RunID: runID, Max: queuedAnswers})
	for _, other := range queued {
		if o, ok := other.Data.(event.InputAnswerData); ok && o.GateID == answer.GateID {
			return refuse("not-found", "no open gate %s on run %s: an answer to it is already queued", answer.GateID, runID), err
		}
	}
	return nil, err
}

// signedBy is an input under the principal who brought it.
func signedBy(in payload.Event, principal string) payload.Event {
	if principal == "" {
		return in
	}
	in = maps.Clone(in)
	path := "/principal"
	if in["kind"] == event.KindInputAnswer {
		path = "/answer/principal"
	}
	in["data"] = payload.With(in["data"], path, principal)
	return in
}

func inputOf(e payload.Event) (in port.NewInput, err error) {
	return in, jsonv.Into(e, &in)
}

// takeBack deletes the blobs an input's values were spilled to, but not
// those it came with.
func (n Node) takeBack(ctx context.Context, runID string, given, stored payload.Event) error {
	had, put := payload.ValueEntries(given), []string{}
	for _, b := range payload.ValueEntries(stored) {
		if !slices.ContainsFunc(had, func(h event.BlobEntry) bool { return h.Blob == b.Blob }) {
			put = append(put, b.Blob)
		}
	}
	if len(put) == 0 {
		return nil
	}
	return n.Stores.Blobs.Delete(ctx, port.DeleteBlobsRequest{RunID: runID, IDs: &put})
}
