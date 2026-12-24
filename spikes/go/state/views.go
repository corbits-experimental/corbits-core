// Package state is the run's one fold (§6): a pure projection of a log
// into the views a director decides on and a node serves.
package state

import (
	"encoding/json"
	"maps"
	"slices"

	"intx/event"
)

// Run is a run's state: one view per name of §6, plus head and the ids the
// run has used. Its JSON is the state as expected.json and the hub write it.
type Run struct {
	Head         int64                   `json:"head"`
	InputIDs     IDSet                   `json:"inputIds"`
	IntentIDs    IDSet                   `json:"intentIds"`
	Status       Status                  `json:"status"`
	Steps        map[string]Step         `json:"steps"`
	Conversation []Entry                 `json:"conversation"`
	InFlight     []event.Event           `json:"inFlight"`
	Gates        []Gate                  `json:"gates"`
	Signals      Signals                 `json:"signals"`
	Timers       []Timer                 `json:"timers"`
	Children     map[string]Child        `json:"children"`
	Messages     []event.MessageSentData `json:"messages"`
	Usage        Usage                   `json:"usage"`
	Isolation    []Sidecar               `json:"isolation"`
	Tools        []event.ToolDefinition  `json:"tools"` // nil, written null, before a listing

	// replacedSeq is the seq of the director.resolved that set PreviousHash.
	replacedSeq int64
}

// IDSet is a set of ids, written as a record of true.
type IDSet map[string]bool

// Status is the status view.
type Status struct {
	Status       string  `json:"status"`
	OpenGates    int     `json:"openGates"`
	RunID        string  `json:"runId,omitzero"`
	StartedID    string  `json:"startedId,omitzero"`
	DirectorRef  string  `json:"directorRef,omitzero"`
	DirectorHash *string `json:"directorHash,omitzero"`
	// PreviousHash is the hash held before the latest that differed from it.
	PreviousHash      *string           `json:"previousHash,omitzero"`
	StartHash         string            `json:"startHash,omitzero"`
	Modules           []event.ModuleRef `json:"modules,omitzero"`
	Trigger           *event.Trigger    `json:"trigger,omitzero"`
	Principal         string            `json:"principal,omitzero"`
	Labels            map[string]string `json:"labels,omitzero"`
	Pool              string            `json:"pool,omitzero"`
	ScheduleToStartMs int64             `json:"scheduleToStartMs,omitzero"`
	StartedAt         string            `json:"startedAt,omitzero"`
	EndedAt           string            `json:"endedAt,omitzero"`
	Output            *event.Ref        `json:"output,omitzero"`
	Error             *event.Failure    `json:"error,omitzero"`
	CancelRequested   *CancelRequest    `json:"cancelRequested,omitzero"`
	Erased            string            `json:"erased,omitzero"`
}

// Run statuses.
const (
	Pending   = "pending"
	Running   = "running"
	Completed = "completed"
	Failed    = "failed"
	Cancelled = "cancelled"
)

// CancelRequest is an input.cancel without its id and sigs.
type CancelRequest struct {
	Reason    string `json:"reason"`
	Origin    string `json:"origin"`
	Principal string `json:"principal,omitzero"`
}

// Step is a StepView.
type Step struct {
	StepID   string         `json:"stepId"`
	Phase    string         `json:"phase"`
	Attempt  int            `json:"attempt"`
	TimerID  string         `json:"timerId,omitzero"`
	Input    *event.Ref     `json:"input,omitzero"`
	Output   *event.Ref     `json:"output,omitzero"`
	InputID  string         `json:"inputId,omitzero"`
	Error    *event.Failure `json:"error,omitzero"`
	RoutedTo string         `json:"routedTo,omitzero"`
	By       string         `json:"by,omitzero"`
	// SettledSeq is the seq of the event that settled the step, 0 until one
	// has: the order the steps settled in.
	SettledSeq int64 `json:"settledSeq,omitzero"`
}

// Step phases.
const (
	PhasePending   = "pending"
	PhaseRunning   = "running"
	PhaseCompleted = "completed"
	PhaseFailed    = "failed"
	PhaseRouted    = "routed"
	PhaseScheduled = "scheduled"
	PhaseCancelled = "cancelled"
	PhaseSkipped   = "skipped"
)

// Settled reports whether a step has reached an end of its own.
func (s Step) Settled() bool {
	switch s.Phase {
	case PhaseCompleted, PhaseFailed, PhaseRouted, PhaseCancelled, PhaseSkipped:
		return true
	}
	return false
}

// Entry is one entry of the conversation view.
type Entry struct {
	Seq  int64      `json:"seq"`
	Turn event.Turn `json:"turn"`
}

// Gate is a GateView: the gate.opened data and when it opened.
type Gate struct {
	event.GateOpenedData
	OpenedAt string `json:"openedAt"`
}

// Signals is the signals view.
type Signals struct {
	Awaited   []event.SignalAwaitedData `json:"awaited"`
	Unmatched []Unmatched               `json:"unmatched"`
	Observed  IDSet                     `json:"observed"`
}

// Unmatched is a signal no await took, without its inputId and sigs.
type Unmatched struct {
	SignalName    string          `json:"signalName"`
	SignalID      string          `json:"signalId"`
	Payload       json.RawMessage `json:"payload,omitzero"`
	CorrelationID *string         `json:"correlationId,omitzero"`
	Principal     string          `json:"principal,omitzero"`
}

// Timer is a TimerView.
type Timer struct {
	TimerID string `json:"timerId"`
	At      string `json:"at"`
	Fired   bool   `json:"fired"`
}

// Child is a ChildView. Children are a map; a reader that needs them in
// an order takes the order spawned, SpawnedSeq (§6, Order).
type Child struct {
	ChildRunID        string    `json:"childRunId"`
	DirectorRef       string    `json:"directorRef"`
	DirectorHash      string    `json:"directorHash,omitzero"`
	Pool              string    `json:"pool,omitzero"`
	ScheduleToStartMs int64     `json:"scheduleToStartMs,omitzero"`
	StepID            string    `json:"stepId,omitzero"`
	Input             event.Ref `json:"input"`
	CancelRequested   bool      `json:"cancelRequested"`
	// CancelInput is the input the child was asked to stop by, until a plain
	// cancel was asked for.
	CancelInput *event.CancelInput  `json:"cancelInput,omitzero"`
	Status      string              `json:"status,omitzero"`
	Output      *event.Ref          `json:"output,omitzero"`
	Error       *event.Failure      `json:"error,omitzero"`
	Usage       []event.SourceUsage `json:"usage,omitzero"`
	SpawnedSeq  int64               `json:"spawnedSeq"`
}

// Usage is the usage view.
type Usage struct {
	BySource       []event.SourceUsage      `json:"bySource"`
	Last           *event.UsageRecordedData `json:"last,omitzero"`
	Inferences     int                      `json:"inferences"`
	Attempts       int                      `json:"attempts"`
	AssistantTurns int                      `json:"assistantTurns"`
	// CycleTurns counts the assistant turns since the run last rested and
	// something from outside its tree arrived; Resting is whether the last
	// turn was a reply that asks for no tool.
	CycleTurns int  `json:"cycleTurns"`
	Resting    bool `json:"resting"`
}

// Sidecar is a SidecarView.
type Sidecar struct {
	SidecarID string            `json:"sidecarId"`
	PublicKey string            `json:"publicKey"`
	Delivered map[string]string `json:"delivered"`
	Status    string            `json:"status"`
}

// Sidecar statuses.
const (
	SidecarLive    = "live"
	SidecarStopped = "stopped"
	SidecarLost    = "lost"
)

// New is the state of an empty log.
func New() *Run {
	return &Run{
		InputIDs:     IDSet{},
		IntentIDs:    IDSet{},
		Status:       Status{Status: Pending},
		Steps:        map[string]Step{},
		Conversation: []Entry{},
		InFlight:     []event.Event{},
		Gates:        []Gate{},
		Signals:      Signals{Awaited: []event.SignalAwaitedData{}, Unmatched: []Unmatched{}, Observed: IDSet{}},
		Timers:       []Timer{},
		Children:     map[string]Child{},
		Messages:     []event.MessageSentData{},
		Usage:        Usage{BySource: []event.SourceUsage{}},
		Isolation:    []Sidecar{},
	}
}

// Clone is a copy the fold may change without changing s. Views hold
// values that are replaced, never changed in place, but for a sidecar's
// delivered names.
func (s *Run) Clone() *Run {
	c := *s
	c.InputIDs = maps.Clone(s.InputIDs)
	c.IntentIDs = maps.Clone(s.IntentIDs)
	c.Steps = maps.Clone(s.Steps)
	c.Conversation = slices.Clone(s.Conversation)
	c.InFlight = slices.Clone(s.InFlight)
	c.Gates = slices.Clone(s.Gates)
	c.Signals = Signals{
		Awaited:   slices.Clone(s.Signals.Awaited),
		Unmatched: slices.Clone(s.Signals.Unmatched),
		Observed:  maps.Clone(s.Signals.Observed),
	}
	c.Timers = slices.Clone(s.Timers)
	c.Children = maps.Clone(s.Children)
	c.Messages = slices.Clone(s.Messages)
	c.Usage.BySource = slices.Clone(s.Usage.BySource)
	c.Isolation = slices.Clone(s.Isolation)
	for i := range c.Isolation {
		c.Isolation[i].Delivered = maps.Clone(c.Isolation[i].Delivered)
	}
	return &c
}

// Ended reports whether the run has its terminal event.
func (s *Run) Ended() bool {
	switch s.Status.Status {
	case Completed, Failed, Cancelled:
		return true
	}
	return false
}

// Intent finds an intent in flight by id.
func (s *Run) Intent(intentID string) (event.Event, bool) {
	return find(s.InFlight, func(e event.Event) bool { return e.Data.(event.IntentData).IntentID == intentID })
}

// GateOpen reports whether the gate is open.
func (s *Run) GateOpen(gateID string) bool {
	_, open := s.Gate(gateID)
	return open
}

// Gate finds an open gate by id.
func (s *Run) Gate(gateID string) (Gate, bool) {
	return find(s.Gates, func(g Gate) bool { return g.GateID == gateID })
}

// Timer finds a timer by id.
func (s *Run) Timer(timerID string) (Timer, bool) {
	return find(s.Timers, func(t Timer) bool { return t.TimerID == timerID })
}

// Declares reports whether the run's director declares the module.
func (s *Run) Declares(module string) bool {
	return slices.ContainsFunc(s.Status.Modules, func(m event.ModuleRef) bool { return m.Name == module })
}

// TimerHeld reports whether the run holds the timer, not yet fired.
func (s *Run) TimerHeld(timerID string) bool {
	t, ok := s.Timer(timerID)
	return ok && !t.Fired
}

func find[T any](list []T, match func(T) bool) (T, bool) {
	if i := slices.IndexFunc(list, match); i >= 0 {
		return list[i], true
	}
	var zero T
	return zero, false
}

// LiveSidecars lists the ids of the sidecars held live.
func (s *Run) LiveSidecars() []string {
	var ids []string
	for _, sc := range s.Isolation {
		if sc.Status == SidecarLive {
			ids = append(ids, sc.SidecarID)
		}
	}
	return ids
}

// ViewNames are the names of the state's views, in the order it writes them.
var ViewNames = []string{
	"status", "steps", "conversation", "inFlight", "gates", "signals",
	"timers", "children", "messages", "usage", "isolation", "tools",
}
