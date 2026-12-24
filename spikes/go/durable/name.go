package durable

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"intx/event"
)

// The ids this format makes for itself. No author's name gives one: a name
// that begins as they do is fitted.
const (
	stopStep    = "durable-stop"
	changedCode = "durable-changed"
	undoPrefix  = "undo-"
)

var (
	idName  = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]{0,79}$`)
	outside = regexp.MustCompile(`[^A-Za-z0-9_-]`)
)

// StepID is the id of the first step so named: the name itself where it can
// be an id, else a readable start of it and its hash.
func StepID(name string) string {
	if idName.MatchString(name) && !strings.HasPrefix(name, undoPrefix) && !strings.HasPrefix(name, "durable-") {
		return name
	}
	start := []rune(name)
	start = start[:min(len(start), 61)]
	return "x-" + outside.ReplaceAllString(string(start), "_") + "_" + event.Hash64(name)
}

// names are the ids the steps of one run of a function have taken, on top of
// those of under.
type names struct {
	under *names
	taken map[string]bool
	// numbered is the last number tried at the end of each name that came
	// again: the ids tried before are still taken.
	numbered map[string]int
}

func newNames(under *names) *names {
	return &names{under: under, taken: map[string]bool{}, numbered: map[string]int{}}
}

func (n *names) isTaken(id string) bool {
	return n != nil && (n.taken[id] || n.under.isTaken(id))
}

func (n *names) last(name string) int {
	if n == nil {
		return 1
	}
	return max(n.numbered[name], n.under.last(name))
}

// next is the id the next step of a name takes, and the number tried last for
// it. The number is the name's, so the id of a long one still fits.
func (n *names) next(name string) (id string, number int) {
	id, number = StepID(name), n.last(name)
	for n.isTaken(id) {
		number++
		id = StepID(fmt.Sprintf("%s-%d", name, number))
	}
	return id, number
}

func (n *names) take(name string) string {
	id, number := n.next(name)
	n.taken[id], n.numbered[name] = true, number
	return id
}

// changedGate is the gate of the k-th time a run was parked. An answer meant
// for an earlier one finds it closed.
func changedGate(k int) string { return fmt.Sprintf("%s-%d", changedCode, k) }

// The ids made of a step and its attempt. A reader makes the one it looks
// for and compares; none is parsed.
func callID(step string, attempt int) string    { return step + "-" + strconv.Itoa(attempt) }
func timeoutID(step string, attempt int) string { return "timeout-" + callID(step, attempt) }
func retryID(step string, attempt int) string   { return "retry-" + callID(step, attempt) }
func sleepID(step string) string                { return "sleep-" + step }
func quietID(step string) string                { return "quiet-" + step }
func undoID(step string) string                 { return undoPrefix + step }

const maxID = 128

// childRunID is the run id of the child an attempt of a step spawns.
func childRunID(runID, step string, attempt int) string {
	id := fmt.Sprintf("%s-%s-%d", runID, strings.NewReplacer("_", "__", "-", "_h").Replace(step), attempt)
	if len(id) <= maxID {
		return id
	}
	hash := event.Hash64(id)
	return id[:maxID-len(hash)-1] + "_" + hash
}
