package main

// A function whose code stayed the same always fits its log: random
// programs are fed random causes, and none may be parked, write an event the
// format or the transitions refuse, or leave a run that never ends once
// everything it waits for has come.

import (
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"testing"

	"intx/durable"
	"intx/event"
	"intx/executor"
	"intx/internal/fixture"
	"intx/state"
)

type chance struct{ *rand.Rand }

func (c chance) of(options ...string) string { return options[c.IntN(len(options))] }

func (c chance) ask() string {
	what := c.of(`"call":{"tool":"a","with":{"object":{}}}`, `"call":{"tool":"b","with":{"object":{}}}`,
		`"child":{"director":"d","with":{"literal":1}}`, `"gate":{"type":"approval"}`, `"signal":{"name":"go"}`,
		`"signal":{"name":"go","of":"x"}`, `"message":{}`, `"sleep":{"ms":5000}`, `"now":{}`,
		`"input":{"kind":"input.payments:receipt"}`, `"op":{"module":"payments","op":"charge","with":{"literal":{"amount":1}}}`)
	if c.IntN(3) == 0 {
		what += `,"retry":{"attempts":3,"backoffMs":10},"idempotent":true`
	}
	if c.IntN(3) == 0 {
		what += `,"timeoutMs":9000`
	}
	if c.IntN(3) == 0 {
		what += `,"undo":{"call":{"tool":"un","with":{"object":{}}},"idempotent":true,"outputAs":"it","retry":{"attempts":2,"backoffMs":10}}`
	}
	ask := `{"await":{` + what + `},"as":"v"}`
	if c.IntN(8) == 0 {
		// Refused, or owed nothing, unless such a step was begun with an undo.
		undo := fmt.Sprintf(`{"await":{"undo":{"step":%q}}}`, c.of("a", "b", "d", "charge", "gate", "a-2"))
		ask += `,{"try":[` + undo + `],"catch":[]}`
	}
	return ask
}

func (c chance) block(depth int) string {
	out := "["
	for i := range 1 + c.IntN(3) {
		if i > 0 {
			out += ","
		}
		out += c.statement(depth)
	}
	return out + "]"
}

func (c chance) statement(depth int) string {
	if depth == 0 {
		return c.ask()
	}
	switch c.IntN(6) {
	case 0:
		return fmt.Sprintf(`{"all":[%s,%s,%s],"most":%d}`, c.block(depth-1), c.block(depth-1), c.block(depth-1), 1+c.IntN(3))
	case 1:
		return fmt.Sprintf(`{"race":[{"name":"p","do":%s},{"name":"q","do":%s}]}`, c.block(depth-1), c.block(depth-1))
	case 2:
		return fmt.Sprintf(`{"try":%s,"catch":%s,"finally":%s}`, c.block(depth-1), c.block(0), c.block(0))
	}
	return c.ask()
}

// cause is something the run waits for, or something nobody asked for.
func (c chance) cause(s *state.Run, n int) (event.Data, string) {
	var waits []func() (event.Data, string)
	for _, e := range s.InFlight {
		waits = append(waits, func() (event.Data, string) {
			id := e.Data.(event.IntentData).IntentID
			result := event.Failed(event.Failure{Code: c.of("down", "interrupted", "port-error"), Message: "no"})
			if c.IntN(3) > 0 {
				result = event.Succeeded(json.RawMessage(`{"chargeId":"c"}`))
				if e.Kind == event.IntentKind("tools", "run") {
					result = event.Succeeded(json.RawMessage(fmt.Sprintf(`{"result":{"callId":%q,"content":%q}}`, id, c.of("x", "y"))))
				}
			}
			return event.NewOutcome(e.Kind, id, result), e.ID
		})
	}
	for _, timer := range s.Timers {
		if !timer.Fired {
			waits = append(waits, func() (event.Data, string) {
				return event.InputTimerData{InputID: event.TimerInputID(timer.TimerID), TimerID: timer.TimerID}, ""
			})
		}
	}
	for _, g := range s.Gates {
		waits = append(waits, func() (event.Data, string) {
			return event.InputAnswerData{InputID: fmt.Sprintf("i%d", n), GateID: g.GateID, Answer: event.GateAnswer{Decision: "approved"}}, ""
		})
	}
	for _, child := range s.SpawnOrder() {
		if child.Status == "" {
			waits = append(waits, func() (event.Data, string) {
				return event.InputChildEndedData{InputID: fmt.Sprintf("_child-%d", n), ChildRunID: child.ChildRunID,
					End: event.ChildEnd{Status: c.of(state.Completed, state.Failed, state.Cancelled)}}, ""
			})
		}
	}
	signal := func(name string, of *string) func() (event.Data, string) {
		return func() (event.Data, string) {
			return event.InputSignalData{InputID: fmt.Sprintf("i%d", n), SignalName: name, SignalID: fmt.Sprintf("s%d", n), Payload: json.RawMessage(`null`), CorrelationID: of}, ""
		}
	}
	from := c.IntN(4) + len(waits)
	switch {
	case from >= len(waits)+3 || len(waits) == 0:
		x := "x"
		waits = append(waits,
			signal("go", nil), signal("go", &x),
			func() (event.Data, string) {
				return event.InputMessageData{InputID: fmt.Sprintf("i%d", n), Message: json.RawMessage(`{"content":"hi"}`)}, ""
			},
			func() (event.Data, string) {
				kind := "input.payments:receipt"
				d, _ := event.DecodeData(kind, fmt.Appendf(nil, `{"inputId":"payments:%d","data":{"chargeId":"c"}}`, n))
				return d, ""
			})
	case n > 60 && c.IntN(20) == 0:
		waits = append(waits, func() (event.Data, string) {
			d, _ := event.DecodeData("input.durable:stop", fmt.Appendf(nil, `{"inputId":"durable:%d","data":{}}`, n))
			return d, ""
		})
	}
	return waits[c.IntN(len(waits))]()
}

func TestTheSameCodeAlwaysFitsItsLog(t *testing.T) {
	codec, err := fixture.Codec()
	if err != nil {
		t.Fatal(err)
	}
	ends, stops := map[string]int{}, 0
	for seed := range uint64(200) {
		c := chance{rand.New(rand.NewPCG(seed, 1))}
		source := c.block(2)
		var program block
		if err := json.Unmarshal([]byte(source), &program); err != nil {
			t.Fatal(err)
		}
		director := durable.New(durableRef, "h1", program.function, fixture.Module("payments"))
		l, err := durables{codec}.newLog("2026-11-24T10:00:00.000Z", director.Modules())
		if err != nil {
			t.Fatal(err)
		}
		start, err := l.append(event.RunStartedData{DirectorRef: durableRef, Trigger: event.Trigger{Type: "manual", Payload: json.RawMessage("null")}}, "")
		if err != nil {
			t.Fatal(err)
		}
		err = l.decide(director, executor.Started{At: start.At}, start.ID)
		for n := 0; err == nil && !l.state.Ended() && n < 400; n++ {
			data, cause := c.cause(l.state.Run, n)
			var e, intent event.Event
			if out, ok := data.(event.OutcomeData); ok {
				intent, _ = l.state.Intent(out.IntentID)
			}
			if e, err = l.append(data, cause); err != nil {
				break
			}
			var on executor.Cause = executor.Input{Event: e}
			if cause != "" {
				on = executor.Outcome{Event: e, Intent: intent}
			}
			err = l.decide(director, on, e.ID)
		}
		if err != nil {
			t.Fatalf("seed %d: %v\n%s", seed, err, source)
		}
		for _, e := range l.events {
			if e.Kind == "durable:parked" {
				t.Fatalf("seed %d was parked: %+v\n%s", seed, e.Data, source)
			}
			// No stop here gives a reason, so a child is told the code its parent
			// ended with.
			if d, ok := e.Data.(event.ChildCancelRequestedData); ok && d.Input != nil {
				var asked struct{ Reason string }
				reading, err := durable.Read(l.events)
				if err != nil || reading.Error == nil || json.Unmarshal(d.Input.Data, &asked) != nil {
					t.Fatalf("seed %d: %v", seed, err)
				}
				if asked.Reason != reading.Error.Code {
					t.Fatalf("seed %d: a child was stopped for %q and its parent for %q", seed, asked.Reason, reading.Error.Code)
				}
				stops++
			}
		}
		if !l.state.Ended() {
			t.Fatalf("seed %d did not end\n%s", seed, source)
		}
		ends[l.state.Status.Status]++
	}
	t.Log(ends, stops)
}
