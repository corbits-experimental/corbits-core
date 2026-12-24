package durable_test

// The format is pinned by the protocol's durable rows, which cmd/testee
// answers; these tests cover what is Go's own: a function under the real
// executor, how a branch let go unwinds, and misuse.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"intx/durable"
	"intx/event"
	"intx/executor"
	"intx/internal/fixture"
	"intx/internal/weatherrun"
	"intx/module"
	"intx/port"
	"intx/schema"
	"intx/state"
)

// tools answers each tool by name, and a tool it lacks with an error.
type tools map[string]string

func (t tools) call(_ context.Context, _ string, input json.RawMessage, _ port.Context) (json.RawMessage, error) {
	var in port.ToolsRunInput
	if err := json.Unmarshal(input, &in); err != nil {
		return nil, err
	}
	text, ok := t[in.Call.Name]
	if !ok {
		return nil, event.Failure{Code: "down", Message: in.Call.Name + " is down"}
	}
	return json.Marshal(map[string]any{"result": map[string]any{"callId": in.Call.ID, "content": text}})
}

type order struct {
	Text string `json:"text"`
}

// run runs a function on a memory node until it waits or ends.
func run(t *testing.T, d *durable.Director, tl tools) (events []event.Event, s *state.Run) {
	t.Helper()
	codec, err := fixture.Codec()
	if err != nil {
		t.Fatal(err)
	}
	nd, ctx := weatherrun.NewNode(codec), context.Background()
	if err := nd.Start(ctx, "run-1", d.Ref(), "two books"); err != nil {
		t.Fatal(err)
	}
	x := nd.Executor("executor-a", d, executor.Ports{Driven: map[string]executor.Driven{"tools": executor.Blocking(tl.call)}})
	if _, err := x.Run(ctx, "run-1"); err != nil {
		t.Fatal(err)
	}
	if events, err = nd.Events(ctx, "run-1"); err != nil {
		t.Fatal(err)
	}
	return events, state.Fold(nil, events)
}

func ship(f *durable.Flow, o order) (string, error) {
	charge, err := durable.Await[string](f, durable.Call("charge", o).
		UndoneByTelling("charge", durable.Call("refund", o)))
	if err != nil {
		return "", err
	}
	if err := durable.Do(f, durable.Call("ship", o)); err != nil {
		return "", fmt.Errorf("shipping: %w", err)
	}
	return charge, nil
}

func TestAFunctionRunsUnderTheExecutor(t *testing.T) {
	_, s := run(t, durable.New("ship", "h1", ship), tools{"charge": "ch-1", "ship": "ok"})
	if s.Status.Status != state.Completed || s.Status.Output.Ref != `json:"ch-1"` {
		t.Fatalf("%+v", s.Status)
	}
}

func TestAFailureIsUndoneUnderTheExecutor(t *testing.T) {
	events, s := run(t, durable.New("ship", "h1", ship), tools{"charge": "ch-1", "refund": "ok"})
	if s.Status.Status != state.Failed || s.Status.Error.Code != "down" || !strings.HasPrefix(s.Status.Error.Message, "shipping: ") {
		t.Fatalf("%+v", s.Status.Error)
	}
	if !slices.ContainsFunc(events, func(e event.Event) bool {
		d, ok := e.Data.(event.IntentData)
		return ok && d.IntentID == "undo-charge-1" && strings.Contains(string(d.Input), `"charge":"ch-1"`)
	}) {
		t.Fatal("the charge was not refunded by what it gave")
	}
	reading, err := durable.Read(events)
	if err != nil || reading.Phase != durable.PhaseEnded || len(reading.Owed) != 0 {
		t.Fatalf("%+v %v", reading, err)
	}
}

func TestAFunctionTakesOneStepBackAndGoesOn(t *testing.T) {
	f := func(f *durable.Flow, o order) (string, error) {
		if err := durable.Do(f, durable.Call("charge", o).UndoneBy(durable.Call("refund", o))); err != nil {
			return "", err
		}
		return durable.Await[string](f, durable.Undo("charge"))
	}
	events, s := run(t, durable.New("back", "h1", f), tools{"charge": "ch-1", "refund": "re-1"})
	if s.Status.Status != state.Completed || s.Status.Output.Ref != `json:"re-1"` {
		t.Fatalf("%+v", s.Status)
	}
	if reading, err := durable.Read(events); err != nil || len(reading.Owed) != 0 {
		t.Fatalf("%+v %v", reading, err)
	}
	// An undo nobody gave a policy is tried ten times, from a second apart.
	if record := s.Steps["undo-charge"].Input.Ref; !strings.Contains(record, `"retry":{"attempts":10,"backoffMs":1000}`) ||
		!strings.Contains(record, `"idempotent":true`) {
		t.Fatal(record)
	}
}

func TestAStepIsIdempotentByItsKindUnlessItSays(t *testing.T) {
	source := event.InferenceSourceRef{SourceID: "s"}
	charge := map[string]int{"amount": 1}
	pay := &module.Module{Name: "pay", Version: 1, Ops: map[string]module.Op{
		"look": {Input: schema.MustCompile(`{}`), Output: schema.MustCompile(`{}`), Idempotent: true},
		"send": {Input: schema.MustCompile(`{}`), Output: schema.MustCompile(`{}`)},
	}}
	cases := map[string]struct {
		step durable.Step
		want bool
	}{
		"a prompt":                 {durable.Prompt(source, "", "hi"), true},
		"a prompt that says not":   {durable.Prompt(source, "", "hi").NotIdempotent(), false},
		"an op its module says is": {durable.Op("pay", "look", charge), true},
		"an op it does not":        {durable.Op("pay", "send", charge), false},
		"a call":                   {durable.Call("a", charge), false},
		"a call that says so":      {durable.Call("a", charge).Idempotent(), true},
		"a child":                  {durable.Child("kid", "", nil), false},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			f := func(f *durable.Flow, _ order) (string, error) { return "", durable.Do(f, c.step.Named("it")) }
			d := durable.New("kinds", "h1", f, pay)
			s := module.Fold(d.Modules(), nil, []event.Event{
				{V: event.Format, Seq: 1, Data: event.RunStartedData{Trigger: event.Trigger{Type: "manual", Payload: json.RawMessage(`{}`)}}},
				{V: event.Format, Seq: 2, Data: event.DirectorResolvedData{DirectorRef: d.Ref(), DirectorHash: d.Hash(), Modules: module.Refs(d.Modules())}},
			})
			commands, err := d.DecideWith(s, executor.Started{At: "2026-11-24T10:00:00.000Z"})
			if err != nil {
				t.Fatal(err)
			}
			started := commands[0].(executor.Append).Decision.(event.StepStartedData)
			if got := strings.Contains(started.Input.Ref, `"idempotent":true`); got != c.want {
				t.Fatal(started.Input.Ref)
			}
		})
	}
}

func TestABranchLetGoUnwindsAndBeginsNothing(t *testing.T) {
	var after, cleaned bool
	f := func(f *durable.Flow, _ order) (string, error) {
		won, err := durable.Race(f,
			durable.Racer[string]{Name: "slow", Do: func(f *durable.Flow) (string, error) {
				defer func() {
					cleaned = true
					_ = durable.Do(f, durable.Call("clean", order{}))
					after = true
				}()
				return durable.Await[string](f, durable.Approval(nil))
			}},
			durable.Racer[string]{Name: "quick", Do: func(f *durable.Flow) (string, error) {
				return durable.Await[string](f, durable.Call("quick", order{}))
			}})
		return won.Winner, err
	}
	events, s := run(t, durable.New("race", "h1", f), tools{"quick": "ok"})
	if s.Status.Status != state.Completed || s.Status.Output.Ref != `json:"quick"` {
		t.Fatalf("%+v", s.Status)
	}
	if !cleaned || after {
		t.Fatalf("cleaned %v, went on after a step it was refused %v", cleaned, after)
	}
	for _, e := range events {
		if d, ok := e.Data.(event.StepStartedData); ok && d.StepID == "clean" {
			t.Fatal("a step was begun by letting go")
		}
	}
}

func TestAChildIsJudgedByTheListWhereThereIsOne(t *testing.T) {
	f := func(f *durable.Flow, _ order) (string, error) {
		return "", durable.Do(f, durable.Child("writer", "", nil))
	}
	d, writer := durable.New("parent", "h1", f), durable.New("writer", "h1", f)
	for name, c := range map[string]struct {
		director *durable.Director
		code     string
	}{
		"no list":            {d, ""},
		"a list that has it": {d.Starting(writer), ""},
		"an empty list":      {d.Starting(), "not-carried"},
	} {
		t.Run(name, func(t *testing.T) {
			_, s := run(t, c.director, nil)
			code := ""
			if s.Status.Error != nil {
				code = s.Status.Error.Code
			}
			if code != c.code {
				t.Fatalf("%+v", s.Status)
			}
		})
	}
}

func TestAMistakeEndsTheFunction(t *testing.T) {
	cases := map[string]struct {
		code string
		f    func(*durable.Flow, order) (string, error)
	}{
		"a race of none": {"not-a-step", func(f *durable.Flow, _ order) (string, error) {
			_, err := durable.Race[string](f)
			return "", err
		}},
		"a panic": {"threw", func(*durable.Flow, order) (string, error) { panic("boom") }},
		"another branch's flow": {"threw", func(outer *durable.Flow, _ order) (string, error) {
			_, err := durable.All(outer, func(*durable.Flow) (string, error) {
				return durable.Await[string](outer, durable.Now())
			})
			return "", err
		}},
		"arguments that are no object": {"threw", func(f *durable.Flow, _ order) (string, error) {
			return "", durable.Do(f, durable.Call("a", "text"))
		}},
		"an undo of a step still to begin": {"threw", func(f *durable.Flow, _ order) (string, error) {
			return "", durable.Do(f, durable.Undo("later"))
		}},
		"a wait of part of a millisecond": {"threw", func(f *durable.Flow, _ order) (string, error) {
			return "", durable.Do(f, durable.Sleep(time.Microsecond))
		}},
		"a retry a week apart": {"threw", func(f *durable.Flow, _ order) (string, error) {
			return "", durable.Do(f, durable.Call("a", order{}).
				Retry(durable.Retry{Attempts: 2, Backoff: time.Second, MaxBackoff: new(7 * 24 * time.Hour)}))
		}},
		"an undo that waits": {"threw", func(f *durable.Flow, _ order) (string, error) {
			return "", durable.Do(f, durable.Now().UndoneBy(durable.Message()))
		}},
		"an output told under no name": {"threw", func(f *durable.Flow, _ order) (string, error) {
			return "", durable.Do(f, durable.Call("a", order{}).UndoneByTelling("", durable.Call("b", order{})))
		}},
		"a signal with the name of an input": {"threw", func(f *durable.Flow, _ order) (string, error) {
			return "", durable.Do(f, durable.SignalOf("input.message", "x"))
		}},
		"an op of a module not carried": {"not-carried", func(f *durable.Flow, _ order) (string, error) {
			return "", durable.Do(f, durable.Op("pay", "send", order{}))
		}},
		"an error with a code of the node's": {"child-failed", func(*durable.Flow, order) (string, error) {
			return "", durable.Fail(event.CodeUnservedAfterStart, "no")
		}},
		"an error with its own code": {"refused", func(*durable.Flow, order) (string, error) {
			return "", fmt.Errorf("checking: %w", durable.Fail("refused", "no"))
		}},
		"a plain error": {"threw", func(*durable.Flow, order) (string, error) { return "", errors.New("no") }},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			_, s := run(t, durable.New("mistake", "h1", c.f), nil)
			if s.Status.Status != state.Failed || s.Status.Error.Code != c.code {
				t.Fatalf("%+v", s.Status.Error)
			}
		})
	}
}

// Each decision runs the function again and stops it where it waits, so a
// goroutine left behind by one would pile up.
func TestADecisionLeavesNoGoroutine(t *testing.T) {
	f := func(f *durable.Flow, _ order) (string, error) {
		_, err := durable.Each(f, []int{1, 2, 3, 4}, 2, func(f *durable.Flow, n int) (string, error) {
			if err := durable.Do(f, durable.Call("quick", order{})); err != nil {
				return "", err
			}
			return durable.Await[string](f, durable.Message())
		})
		return "", err
	}
	before := runtime.NumGoroutine()
	for range 20 {
		run(t, durable.New("each", "h1", f), tools{"quick": "ok"})
	}
	for range 100 {
		if runtime.NumGoroutine() <= before+1 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("%d goroutines before and %d after", before, runtime.NumGoroutine())
}

func TestALongChildsRunIDIsKeptToItsBound(t *testing.T) {
	name := "c" + strings.Repeat("_", 79)
	f := func(f *durable.Flow, _ order) (string, error) {
		return "", durable.Do(f, durable.Child("writer", "", nil).Named(name))
	}
	events, _ := run(t, durable.New("child", "h1", f), nil)
	for _, e := range events {
		if d, ok := e.Data.(event.ChildSpawnedData); ok {
			whole := "run-1-c" + strings.Repeat("__", 79) + "-1"
			whole = whole[:111] + "_" + event.Hash64(whole)
			if d.ChildRunID != whole {
				t.Fatalf("%s, not %s", d.ChildRunID, whole)
			}
			return
		}
	}
	t.Fatal("no child was spawned")
}

// The module's state folds no more once an event of it was erased, and what a
// decision writes itself has to count all the same.
func TestARunWithAnErasedNoteIsParkedAtItsFirstGate(t *testing.T) {
	f := func(f *durable.Flow, _ order) (string, error) { return "", durable.Do(f, durable.Call("z", order{})) }
	d := durable.New("changed", "h2", f)
	at := "2026-11-24T10:00:00.000Z"
	kept, err := event.DecodeData("durable:kept", json.RawMessage(`{"data":{"inputId":"m1","kind":"input.message","data":""}}`))
	if err != nil {
		t.Fatal(err)
	}
	log := []event.Event{
		{Data: event.RunStartedData{Trigger: event.Trigger{Type: "manual", Payload: json.RawMessage(`{}`)}}},
		{Data: event.DirectorResolvedData{DirectorRef: d.Ref(), DirectorHash: d.Hash(), Modules: module.Refs(d.Modules())}},
		{Data: event.StepStartedData{StepID: "a", Attempt: 1, Input: event.Ref{Ref: `json:{"n":1,"message":{}}`}}},
		{Data: kept, Blobs: []event.BlobEntry{{Path: "/data/data", Blob: "sha256-" + strings.Repeat("a", 64), Size: 9}}},
	}
	for i := range log {
		log[i].V, log[i].Seq, log[i].At, log[i].Kind = event.Format, int64(i+1), at, log[i].Data.Kind()
	}
	commands, err := d.DecideWith(module.Fold(d.Modules(), nil, log), executor.Started{At: at})
	if err != nil {
		t.Fatal(err)
	}
	gate, ok := commands[len(commands)-1].(executor.Append).Decision.(event.GateOpenedData)
	if !ok || gate.GateID != "durable-changed-1" {
		t.Fatalf("%+v", commands)
	}
}
