package main

// Plays one stepped row against a testee (stepped/run.ts): one step at a
// time, each answer judged by the matching rule. A pending call is started
// and left running until an `await` of it; a race starts its calls at once
// and judges only the set of their answers.

import (
	"fmt"
	"math"
	"slices"
	"strings"
	"time"
)

// skipError is a row the testee cannot run: skipped, never passed.
type skipError struct{ why string }

func (e skipError) Error() string { return e.why }

// settleTime is how long a pending call is given to reach the port before
// the next step, as a caller that starts a wait and then acts would give
// it; no outcome may depend on it.
const settleTime = 20 * time.Millisecond

type pendingCall struct {
	name string
	w    *waiter
}

// play is one row being played: its testee, bindings and pending calls.
type play struct {
	t       stepTestee
	s       *scope
	typeOf  func(string, any) bool
	pending []pendingCall
}

func (p *play) pendingNamed(name string) (*waiter, error) {
	for _, one := range p.pending {
		if one.name == name {
			return one.w, nil
		}
	}
	return nil, fmt.Errorf("%s is not pending", name)
}

func (p *play) setPending(name string, w *waiter) {
	p.dropPending(name)
	p.pending = append(p.pending, pendingCall{name, w})
}

func (p *play) dropPending(name string) {
	p.pending = slices.DeleteFunc(p.pending, func(one pendingCall) bool { return one.name == name })
}

// judge holds an outcome to a step's answer or refusal, and saves it.
func (p *play) judge(o outcome, step *object) error {
	refused, wantsRefusal := step.at("refused").(*object)
	switch o.kind {
	case "unsupported":
		return skipError{o.unsupported}
	case "refused":
		codes := strings.Join(o.refused, " or ")
		if !wantsRefusal {
			return fmt.Errorf("refused %s", codes)
		}
		code := refused.at("code")
		if code != absent && !slices.ContainsFunc(o.refused, func(one string) bool { return any(one) == code }) {
			return fmt.Errorf("refused %s, not %s", codes, jsString(code))
		}
		return nil
	}
	if wantsRefusal {
		return fmt.Errorf("answered %s, not refused", text(o.answer))
	}
	if want := step.at("answer"); want != absent {
		if err := p.s.match(o.answer, want, "", p.typeOf); err != nil {
			return err
		}
	}
	if name, ok := step.at("saveAs").(string); ok {
		p.s.names[name] = o.answer
	}
	return nil
}

// timerGrain is how early, in ms, a timer may fire by a finer clock.
const timerGrain = 1

// timed holds a call to its step's `elapsed` bounds, in ms.
func timed(started time.Time, elapsed any) error {
	bounds, ok := elapsed.(*object)
	if !ok {
		return nil
	}
	took := float64(time.Since(started).Nanoseconds()) / 1e6
	shown := jsString(math.Round(took))
	if least, ok := bounds.at("min").(float64); ok && took < least-timerGrain {
		return fmt.Errorf("answered in %s ms, before %s", shown, jsString(least))
	}
	if most, ok := bounds.at("max").(float64); ok && took > most {
		return fmt.Errorf("answered in %s ms, after %s", shown, jsString(most))
	}
	return nil
}

// bytesFor is a request's bytes as a testee is sent them.
func (p *play) bytesFor(template any) (any, error) {
	if template == absent {
		return absent, nil
	}
	value, err := p.s.resolve(template)
	if err != nil {
		return nil, err
	}
	if isBytes(value) {
		return canonicalBytes(value)
	}
	return canonicalChunks(value)
}

// start sends a call step's call and leaves it running.
func (p *play) start(step *object) (*waiter, error) {
	request := any(absent)
	if with := step.at("with"); with != absent {
		value, err := p.s.resolve(with)
		if err != nil {
			return nil, err
		}
		if request, err = canonicalBytes(value); err != nil {
			return nil, err
		}
	}
	// {"fed": true}: the bytes come later, by `feed` steps.
	asked, _ := step.at("bytes").(*object)
	fed := asked != nil && asked.at("fed") == true
	bytes := any(absent)
	if !fed {
		var err error
		if bytes, err = p.bytesFor(step.at("bytes")); err != nil {
			return nil, err
		}
	}
	handle, ok := step.at("on").(string)
	if !ok {
		handle = "main"
	}
	operation := jsString(step.at("call"))
	return p.t.call(handle, operation, request, bytes, step.at("signal") == "aborted", fed), nil
}

func (p *play) callStep(step *object) error {
	if step.at("pages") != absent {
		o, err := p.pages(step)
		if err != nil {
			return err
		}
		return p.judge(o, step)
	}
	at := time.Now()
	w, err := p.start(step)
	if err != nil {
		return err
	}
	if name, ok := step.at("pending").(string); ok {
		p.setPending(name, w)
		p.settle(w, step)
		return nil
	}
	o := outcomeOf(w)
	if err := timed(at, step.at("elapsed")); err != nil {
		return err
	}
	return p.judge(o, step)
}

// settle waits until a fed call's port asks for its bytes, else for the
// settle time. A fed call answered before it reads is settled too, where
// the TypeScript runner would wait for ever.
func (p *play) settle(w *waiter, step *object) {
	if asked, _ := step.at("bytes").(*object); asked != nil && asked.at("fed") == true {
		select {
		case <-w.reading:
		case <-w.done:
		}
		return
	}
	time.Sleep(settleTime)
}

func (p *play) awaitStep(step *object) error {
	name := jsString(step.at("await"))
	w, err := p.pendingNamed(name)
	if err != nil {
		return err
	}
	p.dropPending(name)
	at := time.Now()
	if within, ok := step.at("within").(float64); ok {
		select {
		case <-w.done:
		case <-time.After(time.Duration(within * float64(time.Millisecond))):
			return fmt.Errorf("%s did not answer within %s ms", name, jsString(within))
		}
	}
	o := outcomeOf(w)
	if err := timed(at, step.at("elapsed")); err != nil {
		return err
	}
	return p.judge(o, step)
}

func (p *play) step(step *object) error {
	has := func(k string) bool { _, ok := step.get(k); return ok }
	switch {
	case has("call"):
		return p.callStep(step)
	case has("await"):
		return p.awaitStep(step)
	case has("cancel"):
		w, err := p.pendingNamed(jsString(step.at("cancel")))
		if err == nil {
			p.t.cancel(w)
		}
		return err
	case has("feed"):
		w, err := p.pendingNamed(jsString(step.at("feed")))
		if err != nil {
			return err
		}
		bytes, err := p.bytesFor(step.at("bytes"))
		if err != nil {
			return err
		}
		if bytes == absent {
			bytes = nil
		}
		_, err = p.t.ask("feed", "call", float64(w.id), "bytes", bytes, "end", step.at("end") == "close")
		return err
	case has("advance"):
		return p.t.advance(toNumber(step.at("advance")))
	case has("open"):
		_, err := p.t.ask("another", "handle", step.at("open"))
		return err
	case has("race"):
		return p.raceStep(step)
	}
	value, err := p.s.resolve(step.at("check"))
	if err != nil {
		return err
	}
	return p.s.match(value, step.at("answer"), "check", p.typeOf)
}
