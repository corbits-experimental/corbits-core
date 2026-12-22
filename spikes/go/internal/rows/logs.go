package rows

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"intx/door"
	"intx/event"
	"intx/integrity"
	"intx/jsonv"
	"intx/node"
	"intx/payload"
	"intx/port"
)

func (r *Rows) appendVerdict(given struct {
	Placed  map[string]int64
	Head    int64
	Current int64
	Request json.RawMessage
}) (any, error) {
	req, err := payload.ParseAppend(r.codec, given.Request)
	if err != nil {
		return nil, err
	}
	result, write := port.JudgeAppend(port.AppendState{Placed: given.Placed, Head: given.Head, Current: given.Current}, req)
	switch {
	case write:
		return "write", nil
	case result.OK:
		return result, nil
	}
	return refused(string(result.Error)), nil
}

// withEvents is on for a function of events as JSON values: decode gives it
// the rest of what the row gives.
func withEvents[T any](f func(given T, events []payload.Event, v any) (any, error)) func(json.RawMessage) (any, error) {
	return func(raw json.RawMessage) (any, error) {
		return valueOf(raw, func(v any) (any, error) {
			var given T
			if err := json.Unmarshal(raw, &given); err != nil {
				return nil, err
			}
			return f(given, eventsAt(v, "/events"), v)
		})
	}
}

func seal(_ struct{}, events []payload.Event, v any) (any, error) {
	head, _ := payload.At(v, "/head").(map[string]any)
	return integrity.FNV{}.Seal(context.Background(), head, events)
}

func verify(given struct {
	Schemes []string
	Trusted *[]string
}, events []payload.Event, _ any) (any, error) {
	schemes := []integrity.Scheme{}
	for _, id := range given.Schemes {
		if id != (integrity.FNV{}).ID() {
			return nil, fmt.Errorf("no scheme %s", id)
		}
		schemes = append(schemes, integrity.FNV{})
	}
	scheme, signers, broken, err := integrity.Verify(context.Background(), events, schemes, given.Trusted)
	if err != nil {
		return nil, err
	}
	if broken != nil {
		return map[string]any{"ok": false, "seq": broken.Seq}, nil
	}
	return map[string]any{"ok": true, "scheme": scheme.ID(), "signers": named(signers)}, nil
}

// script is a log store that answers as a row says, and notes what it is
// asked.
type script struct {
	answers []any
	asked   []any
}

func (s *script) next(call string, req any) (any, error) {
	s.asked = append(s.asked, map[string]any{call: req})
	if len(s.answers) == 0 {
		return nil, fmt.Errorf("the row scripts no answer to this %s", call)
	}
	answer, _ := s.answers[0].(map[string]any)
	s.answers = s.answers[1:]
	if answer["rejects"] != nil {
		return nil, errors.New("malformed")
	}
	if _, ok := answer[call]; !ok {
		return nil, fmt.Errorf("the row scripts no answer to this %s", call)
	}
	return answer[call], nil
}

func (s *script) Append(_ context.Context, req map[string]any) (out port.AppendResult, err error) {
	answer, err := s.next("append", req)
	if err != nil {
		return out, err
	}
	return out, jsonv.Into(answer, &out)
}

func (s *script) ReadOne(_ context.Context, runID string, seq int64) (payload.Event, error) {
	answer, err := s.next("read", map[string]any{"runId": runID, "fromSeq": seq})
	events, _ := answer.([]any)
	if err != nil || len(events) == 0 {
		return nil, err
	}
	return events[0].(map[string]any), nil
}

func (r *Rows) integrityDoor(raw json.RawMessage) (any, error) {
	return valueOf(raw, func(v any) (any, error) {
		answers, _ := payload.At(v, "/store").([]any)
		store, results := &script{answers: answers, asked: []any{}}, []any{}
		front := integrity.Door{Store: store, Scheme: integrity.FNV{}, Check: func(req map[string]any) bool {
			_, err := payload.ParseAppend(r.codec, jsonv.Canonical(req))
			return err == nil
		}}
		for _, req := range eventsAt(v, "/requests") {
			result, err := front.Append(context.Background(), req)
			if err != nil {
				results = append(results, map[string]string{"rejected": err.Error()})
				continue
			}
			results = append(results, result)
		}
		return map[string]any{"asked": store.asked, "answers": results}, nil
	})
}

func executorDoor(given struct {
	Credential door.Credential
	Call       door.Call
	Facts      door.Facts
	During     *struct {
		Credential *door.Credential
		Facts      *door.Facts
	}
}) any {
	refusal := door.Judge(given.Credential, given.Call, given.Facts)
	if during := given.During; refusal == nil && during != nil {
		if during.Credential != nil {
			given.Credential = *during.Credential
		}
		if during.Facts != nil {
			given.Facts = *during.Facts
		}
		refusal = door.Judge(given.Credential, given.Call, given.Facts)
	}
	if refusal != nil {
		return refused(refusal.Error)
	}
	return "accepted"
}

func nodeInput(given struct {
	Of, TimerID, ChildRunID, ParentRunID string
	End                                  event.ChildEnd
}) any {
	switch given.Of {
	case "timer":
		return node.TimerInput(given.TimerID)
	case "child-end":
		return node.ChildEnded(given.ChildRunID, given.End)
	}
	return node.ChildCancel(given.ParentRunID)
}

func (r *Rows) logs() map[string]func(json.RawMessage) (any, error) {
	return map[string]func(json.RawMessage) (any, error){
		"log.append-verdict": on(r.appendVerdict),
		"log.parse-append": total(func(given struct{ Value json.RawMessage }) any {
			_, err := payload.ParseAppend(r.codec, given.Value)
			return verdict(err == nil, "shape")
		}),
		"integrity.seal":       withEvents(seal),
		"integrity.verify-log": withEvents(verify),
		"integrity.sha256":     withEvents(shaScheme),
		"integrity.door":       r.integrityDoor,
		"integrity.chain-content": func(raw json.RawMessage) (any, error) {
			return valueOf(raw, func(v any) (any, error) { return integrity.Content(payload.At(v, "/event").(map[string]any)), nil })
		},
		"hub.executor-door": total(executorDoor),
		"node.input":        total(nodeInput),
		"node.push-plan": total(func(given struct {
			Owed []node.Push
			Now  *int64
		}) any {
			if given.Now == nil {
				return node.PlanPushes(given.Owed, nil)
			}
			now := time.UnixMilli(*given.Now)
			return node.PlanPushes(given.Owed, &now)
		}),
		"clock.instant": on(func(given struct{ ISO string }) (any, error) {
			t, err := event.ParseTime(given.ISO)
			return t.UnixMilli(), err
		}),
		"blobs.listed": func(raw json.RawMessage) (any, error) {
			return valueOf(raw, func(v any) (any, error) { return payload.Listing(payload.At(v, "/event").(map[string]any)), nil })
		},
	}
}
