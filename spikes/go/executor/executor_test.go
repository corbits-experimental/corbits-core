package executor_test

// The executor's behaviour is pinned by the protocol's scenarios, which
// internal/scenario runs; these tests cover what is this spike's own: the
// weather director end to end, and Go's panics, which the scenarios cannot
// script.

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"intx/event"
	"intx/executor"
	"intx/internal/fixture"
	"intx/internal/weatherrun"
	"intx/module"
	"intx/port"
	"intx/state"
	"intx/transition"
)

func newNode(t *testing.T) *weatherrun.Node {
	t.Helper()
	c, err := fixture.Codec()
	if err != nil {
		t.Fatal(err)
	}
	return weatherrun.NewNode(c)
}

// checkedLog reads a run's log and checks every event parses and is a
// legal transition, as the executor promises.
func checkedLog(t *testing.T, nd *weatherrun.Node, runID string) []event.Event {
	t.Helper()
	events, err := nd.Events(context.Background(), runID)
	if err != nil {
		t.Fatal(err)
	}
	s := state.New()
	for _, e := range events {
		raw, _ := json.Marshal(e)
		if _, err := nd.Codec.ParseEvent(raw); err != nil {
			t.Fatalf("seq %d %s does not parse: %v", e.Seq, e.Kind, err)
		}
		if err := transition.Validate(s, e); err != nil {
			t.Fatalf("seq %d %s is not a legal transition: %v", e.Seq, e.Kind, err)
		}
		s.Apply(e)
	}
	return events
}

func kinds(events []event.Event) string {
	out := make([]string, len(events))
	for i, e := range events {
		out[i] = e.Kind
	}
	return strings.Join(out, " ")
}

func TestWeatherRunsToCompletion(t *testing.T) {
	nd := newNode(t)
	res, err := weatherrun.Weather(context.Background(), nd, "run-weather")
	if err != nil || res.Status != executor.Done {
		t.Fatalf("%v %v", res, err)
	}
	events := checkedLog(t, nd, "run-weather")
	want := "run.started director.resolved turn.appended intent.inference.complete outcome.inference.complete turn.appended usage.recorded intent.tools.run outcome.tools.run turn.appended intent.inference.complete outcome.inference.complete turn.appended usage.recorded run.completed"
	if got := kinds(events); got != want {
		t.Fatalf("log\n got: %s\nwant: %s", got, want)
	}
	if got := state.Fold(nil, events).Status.Output.Ref; got != "text:It is 18C and sunny in Paris." {
		t.Fatalf("output %s", got)
	}
}

// panicky is a director that panics deciding started, or issues tools.list
// on a port that panics.
type panicky struct{ inDecide bool }

func (panicky) Ref() string  { return "panicky" }
func (panicky) Hash() string { return "h1" }
func (p panicky) Decide(_ *state.Run, c executor.Cause) ([]executor.Command, error) {
	if p.inDecide {
		panic("boom")
	}
	if _, ok := c.(executor.Started); ok {
		return []executor.Command{executor.Issue{Port: "tools", Op: "list", Input: struct{}{}}}, nil
	}
	return []executor.Command{executor.Complete{}}, nil
}

type panickingPort struct{}

func (panickingPort) Call(context.Context, string, json.RawMessage, port.Context) executor.Answer {
	panic("boom")
}

// A panic is Go's throw: in decide it fails the run director-error, in a
// port it is the call's port-error, and neither stops the executor.
func TestAPanicIsAThrow(t *testing.T) {
	cases := []struct {
		name, kind, code string
		director         panicky
	}{
		{"in decide", event.KindRunFailed, "director-error", panicky{inDecide: true}},
		{"in a port", event.OutcomeKind("tools", "list"), "port-error", panicky{}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			nd := newNode(t)
			ctx := context.Background()
			if err := nd.Start(ctx, "run-1", tc.director.Ref(), weatherrun.Question); err != nil {
				t.Fatal(err)
			}
			ports := executor.Ports{Driven: map[string]executor.Driven{"tools": panickingPort{}}}
			res, err := nd.Executor("executor-a", tc.director, ports).Run(ctx, "run-1")
			if err != nil || res.Status != executor.Done {
				t.Fatalf("%v %v", res, err)
			}
			for _, e := range checkedLog(t, nd, "run-1") {
				if e.Kind != tc.kind {
					continue
				}
				f := failureIn(e.Data)
				if f == nil || f.Code != tc.code || !strings.Contains(f.Message, "boom") {
					t.Fatalf("%s holds %+v", e.Kind, e.Data)
				}
				return
			}
			t.Fatalf("no %s", tc.kind)
		})
	}
}

func failureIn(d event.Data) *event.Failure {
	switch d := d.(type) {
	case event.RunFailedData:
		return &d.Error
	case event.OutcomeData:
		return d.Result.Error
	}
	return nil
}

// payer issues two ops of a module as it starts, and ends once neither is in
// flight. Under h2 it carries that module no more.
type payer struct{ hash string }

func (payer) Ref() string    { return "payer" }
func (p payer) Hash() string { return p.hash }

func (p payer) Modules() []*module.Module {
	if p.hash == "h2" {
		return nil
	}
	return []*module.Module{fixture.Module("payments")}
}

func (payer) Decide(s *state.Run, c executor.Cause) ([]executor.Command, error) {
	if _, ok := c.(executor.Started); ok {
		charge := func(id string) executor.Command {
			return executor.Module{Kind: "intent.payments:charge", Data: json.RawMessage(`{"amount":5}`), IntentID: id}
		}
		return []executor.Command{charge("c1"), charge("c2")}, nil
	}
	if len(s.InFlight) > 0 {
		return nil, nil
	}
	return []executor.Command{executor.Complete{}}, nil
}

// Each op left in flight gets its outcome in a decision of its own, so the
// second is written once the new code has declared no module.
func TestOpsInFlightOutliveTheirModule(t *testing.T) {
	nd, ctx := newNode(t), context.Background()
	if err := nd.Start(ctx, "run-1", payer{}.Ref(), weatherrun.Question); err != nil {
		t.Fatal(err)
	}
	called := make(chan struct{}, 2)
	hang := executor.Blocking(func(ctx context.Context, _ string, _ json.RawMessage, _ port.Context) (json.RawMessage, error) {
		called <- struct{}{}
		<-ctx.Done()
		return nil, ctx.Err()
	})
	first := nd.Executor("executor-a", payer{"h1"}, executor.Ports{Modules: map[string]executor.Adapter{
		"payments": {"charge": func(ctx context.Context, input json.RawMessage, pc port.Context) executor.Answer {
			return hang.Call(ctx, "charge", input, pc)
		}},
	}})
	stopped := make(chan error, 1)
	go func() {
		_, err := first.Run(ctx, "run-1")
		stopped <- err
	}()
	<-called
	<-called
	first.Stop()
	if err := <-stopped; err != nil {
		t.Fatal(err)
	}
	res, err := nd.Executor("executor-b", payer{"h2"}, executor.Ports{}).Run(ctx, "run-1")
	if err != nil || res.Status != executor.Done {
		t.Fatalf("%v %v", res, err)
	}
	log := kinds(checkedLog(t, nd, "run-1"))
	if strings.Count(log, "outcome.payments:charge") != 2 || !strings.HasSuffix(log, "run.completed") {
		t.Fatal(log)
	}
}
