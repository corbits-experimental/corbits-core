// Package weatherrun runs the weather director end to end on the memory
// adapters: one run to completion, one recovered by a second executor
// after the first stopped with a call in flight, and one cancelled with a
// call in flight.
package weatherrun

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"intx/event"
	"intx/executor"
	"intx/internal/scripted"
	"intx/memstore"
	"intx/node"
	"intx/port"
	"intx/weather"
)

// Node is a single-process node: memory stores, a codec, a clock that
// ticks a second per reading and ids that count.
type Node struct {
	Codec *event.Codec
	Log   *memstore.LogStore
	Lease *memstore.Lease
	Inbox *memstore.Inbox

	mu  sync.Mutex
	now time.Time
	n   int
}

func NewNode(codec *event.Codec) *Node {
	nd := &Node{Codec: codec, Log: memstore.NewLogStore(),
		now: time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)}
	nd.Lease, nd.Inbox = memstore.NewLease(nd.Clock), memstore.NewInbox(nd.Clock)
	return nd
}

// Clock reads the node's time and moves it on a second.
func (nd *Node) Clock() time.Time {
	nd.mu.Lock()
	defer nd.mu.Unlock()
	t := nd.now
	nd.now = nd.now.Add(time.Second)
	return t
}

// ID mints the next id.
func (nd *Node) ID() string {
	nd.mu.Lock()
	defer nd.mu.Unlock()
	nd.n++
	return fmt.Sprintf("id-%d", nd.n)
}

// Executor builds an executor on the node's stores that holds director d.
func (nd *Node) Executor(id string, d executor.Director, ports executor.Ports) *executor.Executor {
	ports.LogStore, ports.Lease, ports.Inbox = nd.Log, nd.Lease, nd.Inbox
	return executor.New(executor.Options{
		ExecutorID: id, Ports: ports, Codec: nd.Codec, Clock: nd.Clock, IDs: nd.ID,
		Directors: func(ref, _ string) executor.Director {
			if ref == d.Ref() {
				return d
			}
			return nil
		},
	})
}

// Start appends run.started for a run of director ref asked text.
func (nd *Node) Start(ctx context.Context, runID, ref, text string) error {
	payload, err := json.Marshal(map[string]string{"text": text})
	if err != nil {
		return err
	}
	n := node.Node{Stores: port.Stores{LogStore: nd.Log, Lease: nd.Lease, Inbox: nd.Inbox}, ExecutorID: "node", Clock: nd.Clock, IDs: nd.ID}
	res, err := n.Start(ctx, runID, node.Duty{DirectorRef: ref, Trigger: event.Trigger{Type: "message", Payload: payload}})
	if err == nil && res != node.Started {
		err = fmt.Errorf("start %s: %s", runID, res)
	}
	return err
}

// Events reads a run's whole log.
func (nd *Node) Events(ctx context.Context, runID string) ([]event.Event, error) {
	return nd.Log.Read(ctx, port.ReadRequest{RunID: runID})
}

// Source is the inference source the weather agent asks.
var Source = event.InferenceSourceRef{SourceID: "scripted"}

// Director is the weather agent asking Source.
var Director = weather.Director{Source: Source}

// Question is what every scenario asks the weather agent.
const Question = "What is the weather in Paris?"

// Replies are the model's two answers: a tool call, then the reply.
func Replies() []port.InferenceOutput {
	call := event.ToolCall{ID: "call-1", Name: "weather", Arguments: json.RawMessage(`{"city":"Paris"}`)}
	return []port.InferenceOutput{
		scripted.Reply("2026-12-01T09:00:00.000Z", "Let me check.", call),
		scripted.Reply("2026-12-01T09:00:01.000Z", "It is 18C and sunny in Paris."),
	}
}

// Tools is the weather tool.
var Tools = scripted.Tools{Text: "18C and sunny", Definitions: []event.ToolDefinition{weather.Tool}}

// ports are the driven ports given: the model, and the tools when given.
func ports(model *scripted.Inference, tools ...scripted.Tools) executor.Ports {
	driven := map[string]executor.Driven{"inference": executor.Blocking(model.Call)}
	for _, t := range tools {
		driven["tools"] = executor.Blocking(t.Call)
	}
	return executor.Ports{Driven: driven}
}

// Ran is what a run in the background returned.
type Ran struct {
	Result executor.Result
	Err    error
}

// RunUntilCalled runs x on runID in the background and returns once model
// is first called, with the channel the run's end arrives on. A run that
// ends before it calls the model is an error, so no caller waits forever.
func RunUntilCalled(ctx context.Context, x *executor.Executor, runID string, model *scripted.Inference) (<-chan Ran, error) {
	done := make(chan Ran, 1)
	go func() {
		res, err := x.Run(ctx, runID)
		done <- Ran{res, err}
	}()
	select {
	case <-model.Called():
		return done, nil
	case r := <-done:
		return nil, fmt.Errorf("run %s ended %s before it called the model: %v", runID, r.Result.Status, r.Err)
	}
}

// Weather runs the weather agent to completion with one executor.
func Weather(ctx context.Context, nd *Node, runID string) (executor.Result, error) {
	if err := nd.Start(ctx, runID, Director.Ref(), Question); err != nil {
		return executor.Result{}, err
	}
	x := nd.Executor("executor-a", Director, ports(&scripted.Inference{Replies: Replies()}, Tools))
	return x.Run(ctx, runID)
}

// Recovery starts the weather agent on an executor whose model never
// answers, stops that executor with the call in flight, and has a second
// executor take the run over to completion.
func Recovery(ctx context.Context, nd *Node, runID string) (first, second executor.Result, err error) {
	if err := nd.Start(ctx, runID, Director.Ref(), Question); err != nil {
		return first, second, err
	}
	hang := &scripted.Inference{}
	a := nd.Executor("executor-a", Director, ports(hang, Tools))
	done, err := RunUntilCalled(ctx, a, runID, hang)
	if err != nil {
		return first, second, err
	}
	a.Stop()
	stopped := <-done
	if stopped.Err != nil {
		return stopped.Result, second, stopped.Err
	}
	b := nd.Executor("executor-b", Director, ports(&scripted.Inference{Replies: Replies()}, Tools))
	second, err = b.Run(ctx, runID)
	return stopped.Result, second, err
}

// Cancel starts the weather agent on a model that never answers and
// cancels the run while the call is in flight.
func Cancel(ctx context.Context, nd *Node, runID string) (executor.Result, error) {
	if err := nd.Start(ctx, runID, Director.Ref(), Question); err != nil {
		return executor.Result{}, err
	}
	hang := &scripted.Inference{}
	done, err := RunUntilCalled(ctx, nd.Executor("executor-a", Director, ports(hang)), runID, hang)
	if err != nil {
		return executor.Result{}, err
	}
	cancel := port.NewInput{Kind: event.KindInputCancel, Data: event.InputCancelData{InputID: "cancel-1", Reason: "operator stopped the run", Origin: "operator"}}
	if _, err := nd.Inbox.Push(ctx, port.PushRequest{RunID: runID, Input: cancel}); err != nil {
		return executor.Result{}, err
	}
	r := <-done
	return r.Result, r.Err
}
