package rows

import (
	"encoding/json"

	"intx/event"
	"intx/node"
	"intx/payload"
	"intx/port"
	"intx/state"
)

type removeGiven struct {
	RunID     string           `json:"runId"`
	Lease     node.LeaseAnswer `json:"lease"`
	Run       *log             `json:"run"`
	Head      int64            `json:"head"`
	Principal string           `json:"principal"`
	Values    []event.ValueRef `json:"values"`
	Queued    []port.NewInput  `json:"queued"`
}

func codeOf(f *event.Failure) any {
	if f == nil {
		return nil
	}
	return map[string]string{"code": f.Code}
}

// draft is an event a node appends, its envelope not yet filled.
type draft struct {
	Kind string     `json:"kind"`
	Data event.Data `json:"data"`
}

// without drops a map's entries that say nothing.
func without(m map[string]any) map[string]any {
	for key, value := range m {
		if list, ok := value.([]node.Reconcile); value == nil || (ok && len(list) == 0) {
			delete(m, key)
		}
	}
	return m
}

// removal answers what a removal's verdict is of what a row gives.
func (r *Rows) removal(judge func(node.RemoveFacts, removeGiven) node.Verdict[node.Removed]) func(json.RawMessage) (any, error) {
	return on(func(given removeGiven) (any, error) {
		facts := node.RemoveFacts{
			RunID: given.RunID, Lease: given.Lease, Head: given.Head, Principal: given.Principal,
			Over: payload.SpillOver, Queued: given.Queued,
		}
		if given.Run != nil {
			events, err := given.Run.Parse(r.codec)
			if err != nil {
				return nil, err
			}
			facts.Events = events
		}
		v := judge(facts, given)
		out := map[string]any{"refused": codeOf(v.Answer), "before": v.Before, "reconcile": v.Reconcile}
		if v.Append != nil {
			drafts := make([]draft, len(v.Append.Events))
			for i, e := range v.Append.Events {
				drafts[i] = draft{e.Kind, e.Data}
			}
			out["append"] = map[string]any{"expectedSeq": v.Append.ExpectedSeq, "events": drafts, "refused": codeOf(v.Append.Refused)}
		}
		return without(out), nil
	})
}

func (r *Rows) firstAppend(given struct {
	Lease node.LeaseAnswer
	Fresh bool
	First json.RawMessage
	Fork  bool
}) (any, error) {
	facts := node.FirstFacts{Lease: given.Lease, Fresh: given.Fresh}
	if given.First != nil {
		facts.First = &node.First{}
		if json.Unmarshal(given.First, &facts.First.Refused) != nil {
			var run log
			if err := json.Unmarshal(given.First, &run); err != nil {
				return nil, err
			}
			events, err := run.Parse(r.codec)
			if err != nil {
				return nil, err
			}
			facts.First = &node.First{Events: events}
		}
	}
	v := node.StartFirst(facts, given.Fork)
	out := map[string]any{"answer": v.Answer}
	if v.Release != "" {
		out["release"] = v.Release
	}
	if v.Append != nil {
		ids := make([]string, len(v.Append.Events))
		for i, e := range v.Append.Events {
			ids[i] = e.ID
		}
		out["append"] = map[string]any{
			"expectedSeq": v.Append.ExpectedSeq, "events": ids, "refused": v.Append.Refused, "conflict": v.Append.Conflict,
		}
	}
	return out, nil
}

func (r *Rows) forkCut(given struct {
	Run     log
	Through json.Number
	Held    []*int64
}) (any, error) {
	events, err := given.Run.Parse(r.codec)
	if err != nil {
		return nil, err
	}
	if len(events) == 0 {
		return refused("no-such-run"), nil
	}
	// A seq that is no integer is one no event has.
	through, _ := given.Through.Int64()
	prefix, f := node.PrefixOf(events, events[0].RunID, through)
	if f != nil {
		return refused(f.Code), nil
	}
	if node.GoneValue(events, prefix, given.Held) != "" {
		return refused("not-found"), nil
	}
	return map[string]int{"copied": len(prefix)}, nil
}

func (r *Rows) duties(given struct {
	Run  log
	Runs map[string]log
}) (any, error) {
	run, err := r.fold(&given.Run)
	if err != nil {
		return nil, err
	}
	runs := map[string]*state.Run{}
	for id, other := range given.Runs {
		if runs[id], err = r.fold(&other); err != nil {
			return nil, err
		}
	}
	return node.DutiesOf(run, func(id string) *state.Run { return runs[id] })
}

func (r *Rows) unserved(given struct {
	Run  log
	Seen node.Seen
}) (any, error) {
	run, err := r.fold(&given.Run)
	if err != nil {
		return nil, err
	}
	settled, appended := node.SettleUnserved(run, given.Seen), []any{}
	for _, d := range settled.Append {
		said := map[string]string{"kind": d.Kind}
		if in, ok := d.Data.(event.Input); ok {
			said["inputId"] = in.ID()
		}
		switch d := d.Data.(type) {
		case event.InputRefusedData:
			said["code"] = d.Code
		case event.RunFailedData:
			said["code"] = d.Error.Code
		}
		appended = append(appended, said)
	}
	return map[string]any{"append": appended, "ack": settled.Ack}, nil
}

func (r *Rows) nodes() map[string]func(json.RawMessage) (any, error) {
	plain := func(judge func(node.RemoveFacts) node.Verdict[node.Removed]) func(json.RawMessage) (any, error) {
		return r.removal(func(f node.RemoveFacts, _ removeGiven) node.Verdict[node.Removed] { return judge(f) })
	}
	return map[string]func(json.RawMessage) (any, error){
		"node.erase-run":     plain(node.EraseRun),
		"node.delete-run":    plain(node.DeleteRun),
		"node.erase-unnamed": plain(node.EraseUnnamed),
		"node.erase-values": r.removal(func(f node.RemoveFacts, given removeGiven) node.Verdict[node.Removed] {
			return node.EraseValues(f, given.Values)
		}),
		"node.first-append": on(r.firstAppend),
		"node.fork-cut":     on(r.forkCut),
		"node.duties":       on(r.duties),
		"node.unserved":     on(r.unserved),
	}
}
