package main

// A stepped row from its start to its end (stepped/run.ts's runRow): the
// capabilities it requires, the port opened fresh for it, its steps one
// at a time, and its calls still pending cancelled before the port is
// closed. Also the race step, which starts its calls at once.

import (
	"errors"
	"slices"
)

func (p *play) raceStep(step *object) error {
	calls, _ := step.at("race").([]any)
	started := make([]*waiter, 0, len(calls))
	for _, one := range calls {
		call, _ := one.(*object)
		if call == nil {
			call = newObject()
		}
		w, err := p.start(call)
		if err != nil {
			return err
		}
		started = append(started, w)
	}
	outcomes := make([]outcome, len(started))
	for i, w := range started {
		outcomes[i] = outcomeOf(w)
	}
	values := make([]any, len(outcomes))
	for i, o := range outcomes {
		switch o.kind {
		case "unsupported":
			return skipError{o.unsupported}
		case "refused":
			codes := make([]any, len(o.refused))
			for j, code := range o.refused {
				codes[j] = code
			}
			values[i] = obj("refused", codes)
		default:
			values[i] = o.answer
		}
	}
	if err := p.s.match(values, step.at("answers"), "race", p.typeOf); err != nil {
		return err
	}
	if name, ok := step.at("saveAs").(string); ok {
		p.s.names[name] = values
	}
	return nil
}

// rowReport is how one row went.
type rowReport struct {
	result, message string
	step            int
	missing         []string
}

// runRow plays a row on a testee that offers `offers`; a testee that
// cannot open or close a port stops the run.
func runRow(t stepTestee, row *object, offers []string, typeOf func(string, any) bool) rowReport {
	requires := stringsOf(plain(row.at("requires")))
	missing := slices.DeleteFunc(slices.Clone(requires), func(one string) bool { return slices.Contains(offers, one) })
	if len(missing) > 0 {
		return rowReport{result: "skipped", step: -1, missing: missing}
	}
	given, _ := row.at("given").(*object)
	clock := ""
	if given != nil && slices.Contains(requires, "clock") {
		clock, _ = given.at("clock").(string)
	}
	fixture, err := t.open(jsString(row.at("port")), clock)
	if err != nil {
		fail(err)
	}
	p := &play{t: t, s: newScope(given, t.now), typeOf: typeOf}
	if fixture != absent {
		p.s.names["fixture"] = fixture
	}
	report := p.steps(row)
	for _, one := range p.pending {
		t.cancel(one.w)
	}
	if _, err := t.ask("close"); err != nil {
		fail(err)
	}
	return report
}

func (p *play) steps(row *object) rowReport {
	steps, _ := row.at("steps").([]any)
	for i, one := range steps {
		step, _ := one.(*object)
		if step == nil {
			step = newObject()
		}
		err := p.step(step)
		var skip skipError
		switch {
		case errors.As(err, &skip):
			return rowReport{result: "skipped", step: -1, message: skip.why}
		case err != nil:
			return rowReport{result: "fail", step: i, message: err.Error()}
		}
	}
	return rowReport{result: "pass", step: -1}
}
