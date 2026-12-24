package transition

import (
	"strings"

	"intx/event"
	"intx/state"
)

func input(s *state.Run, d event.Input) error {
	id := d.ID()
	if s.InputIDs[id] {
		return refuse(InputIDUnused, "input %s is already in the log", id)
	}
	if err := InputNames(d); err != nil {
		return err
	}
	switch d := d.(type) {
	case event.InputTimerData:
		if want := event.TimerInputID(d.TimerID); id != want {
			return refuse(TimerInputID, "input.timer must have input id %s", want)
		}
		// An executor acks such a firing unrecorded; only a log written
		// otherwise holds one.
		if !s.TimerHeld(d.TimerID) {
			return refuse(TimerHeldUnfired, "input.timer: timer %s is not set or has fired", d.TimerID)
		}
	}
	return nil
}

// InputNames refuses an input for how its id, or the signal it brings, is
// spelled, whatever the state of its run.
func InputNames(d event.Input) error {
	if err := partition(d.Kind(), d.ID(), event.Classify(d.Kind())); err != nil {
		return err
	}
	if signal, ok := d.(event.InputSignalData); ok && (signal.SignalName == event.KindInputMessage || event.AwaitsInput(signal.SignalName)) {
		return refuse(SignalNameFree, "input.signal named %s: that name is an input's kind", signal.SignalName)
	}
	return nil
}

// partition checks an input id is in its kind's part (§3.6): a module
// input's begins with its module and a colon and goes on, a kernel input's
// holds no colon, and only input.timer's begins _timer-.
func partition(kind, id string, k event.KindOf) error {
	if k.Module != "" {
		if rest, ok := strings.CutPrefix(id, k.Module+":"); !ok || rest == "" {
			return refuse(InputIDPartition, "%s must have an input id that begins %s:", kind, k.Module)
		}
		return nil
	}
	if strings.Contains(id, ":") {
		return refuse(InputIDPartition, "%s has input id %s: a colon belongs to a module's ids", kind, id)
	}
	if kind != event.KindInputTimer && strings.HasPrefix(id, event.TimerInputID("")) {
		return refuse(InputIDPartition, "%s has input id %s, which belongs to a timer", kind, id)
	}
	return nil
}
