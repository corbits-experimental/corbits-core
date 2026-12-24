package main

// What one decision costs of a run that has settled all but the last of its
// steps. It has to grow with the steps and not with their square:
//
//	go test -run '^$' -bench . ./cmd/testee

import (
	"encoding/json"
	"fmt"
	"testing"

	"intx/durable"
	"intx/event"
	"intx/executor"
	"intx/internal/fixture"
)

func call(f *durable.Flow) (string, error) {
	return durable.Await[string](f, durable.Call("a", map[string]int{"amount": 1}))
}

// shapes are functions of n steps, all of one name: one after another, and
// all at once.
var shapes = map[string]func(n int) func(*durable.Flow, any) (any, error){
	"loop": func(n int) func(*durable.Flow, any) (any, error) {
		return func(f *durable.Flow, _ any) (any, error) {
			for range n {
				if _, err := call(f); err != nil {
					return nil, err
				}
			}
			return nil, nil
		}
	},
	"wide": func(n int) func(*durable.Flow, any) (any, error) {
		return func(f *durable.Flow, _ any) (any, error) {
			return durable.Each(f, make([]int, n), n, func(f *durable.Flow, _ int) (string, error) { return call(f) })
		}
	},
}

func BenchmarkDecision(b *testing.B) {
	codec, err := fixture.Codec()
	if err != nil {
		b.Fatal(err)
	}
	for _, shape := range []string{"loop", "wide"} {
		for _, n := range []int{200, 800, 2000} {
			b.Run(fmt.Sprintf("%s-%d", shape, n), func(b *testing.B) {
				director := durable.New(durableRef, "h1", shapes[shape](n))
				l, err := durables{codec}.newLog("2026-11-24T10:00:00.000Z", director.Modules())
				if err != nil {
					b.Fatal(err)
				}
				// The log is written by hand: to decide on each of its events
				// would take longer than what is measured.
				settle := longLog(l, shape == "wide", n)
				cause := executor.Outcome{Event: settle}
				b.ReportAllocs()
				for b.Loop() {
					if _, err := director.DecideWith(l.state, cause); err != nil {
						b.Fatal(err)
					}
				}
			})
		}
	}
}

// BenchmarkBegin is the one decision that begins n steps at once.
func BenchmarkBegin(b *testing.B) {
	codec, err := fixture.Codec()
	if err != nil {
		b.Fatal(err)
	}
	for _, n := range []int{200, 800, 2000} {
		b.Run(fmt.Sprint(n), func(b *testing.B) {
			director := durable.New(durableRef, "h1", shapes["wide"](n))
			l, err := durables{codec}.newLog("2026-11-24T10:00:00.000Z", director.Modules())
			if err != nil {
				b.Fatal(err)
			}
			longLog(l, false, 0)
			for b.Loop() {
				if _, err := director.DecideWith(l.state, executor.Started{At: "2026-11-24T10:00:01.000Z"}); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

// longLog writes the log of n steps up to the answer of the last, which it
// returns.
func longLog(l *logged, wide bool, n int) (last event.Event) {
	add := func(data event.Data) event.Event {
		e := l.after(data, "e1")
		l.add(e)
		return e
	}
	id := func(i int) string {
		if i == 1 {
			return "a"
		}
		return fmt.Sprintf("a-%d", i)
	}
	begin := func(i int) {
		record := fmt.Sprintf(`json:{"n":%d,"call":{"tool":"a","with":{"amount":1}}}`, i)
		add(event.StepStartedData{StepID: id(i), Attempt: 1, Input: event.Ref{Ref: record}})
		add(event.NewIntent("tools", "run", id(i)+"-1", json.RawMessage(`{}`)))
	}
	answer := func(i int) event.Event {
		result := json.RawMessage(fmt.Sprintf(`{"result":{"callId":"%s-1","content":"ok"}}`, id(i)))
		return add(event.NewOutcome(event.IntentKind("tools", "run"), id(i)+"-1", event.Succeeded(result)))
	}
	add(event.RunStartedData{DirectorRef: durableRef, Trigger: event.Trigger{Type: "manual", Payload: json.RawMessage("null")}})
	add(event.DirectorResolvedData{DirectorRef: durableRef, DirectorHash: "h1", Modules: []event.ModuleRef{durable.Module.Ref()}})
	for i := 1; wide && i <= n; i++ {
		begin(i)
	}
	for i := 1; i <= n; i++ {
		if !wide {
			begin(i)
		}
		if last = answer(i); i < n {
			add(event.StepCompletedData{StepID: id(i), Attempt: 1, Output: event.Ref{Ref: `json:"ok"`}})
		}
	}
	return last
}
