package main

// The runner's pager (stepped/pages.ts), for an operation that pages
// (`log-store.list-runs`): it asks again with each page's cursor and
// answers {runIds, cursor} for every page read. `all` stops at a page with
// no cursor, as a reader listing everything does; `follow` stops at an
// empty page and answers the cursor to ask with next, as a reader that
// keeps asking does. Either fails when a page holds more than its limit,
// and `follow` when a page that is not empty has no cursor.

import (
	"errors"
	"fmt"
)

const pageLimit = 100.0

// page asks for one page; a page is its answer, any other outcome ends
// the paging.
func (p *play) page(step *object, request *object) (*object, outcome, error) {
	handle, ok := step.at("on").(string)
	if !ok {
		handle = "main"
	}
	o := outcomeOf(p.t.call(handle, jsString(step.at("call")), request, absent, false, false))
	if o.kind != "answer" {
		return nil, o, nil
	}
	answer, _ := o.answer.(*object)
	runIds, err := pageRuns(o.answer)
	if err != nil {
		return nil, o, err
	}
	limit := toNumber(request.at("limit"))
	if float64(len(runIds)) > limit {
		return nil, o, fmt.Errorf("a page of %d runs, over its limit %s", len(runIds), jsString(limit))
	}
	return answer, o, nil
}

func (p *play) pages(step *object) (outcome, error) {
	with := step.at("with")
	if with == absent {
		with = newObject()
	}
	resolved, err := p.s.resolve(with)
	if err != nil {
		return outcome{}, err
	}
	asked, err := canonicalBytes(resolved)
	if err != nil {
		return outcome{}, err
	}
	base := obj("limit", pageLimit)
	if o, ok := asked.(*object); ok {
		for _, k := range o.keys() {
			base.set(k, o.vals[k])
		}
	}
	cursor, hasCursor := base.at("cursor").(string)
	return p.pagesFrom(step, base, cursor, hasCursor)
}

// pageRuns is a page's runIds. A page that has none fails the step with
// the TypeError the reference runner throws on Bun reading
// answer.runIds.length, so the two report it alike.
func pageRuns(answer any) ([]any, error) {
	if answer == nil {
		return nil, errors.New("null is not an object (evaluating 'answer.runIds')")
	}
	page, _ := answer.(*object)
	if page == nil || page.at("runIds") == absent {
		return nil, errors.New("undefined is not an object (evaluating 'answer.runIds.length')")
	}
	runIds, isList := page.at("runIds").([]any)
	if !isList {
		return nil, errors.New("a page's runIds is not a list")
	}
	return runIds, nil
}

// pagesFrom reads the pages from cursor on, one ask after another.
func (p *play) pagesFrom(step, base *object, cursor string, hasCursor bool) (outcome, error) {
	runIds := []any{}
	for {
		request := base
		if hasCursor {
			request = withKey(base, "cursor", cursor)
		}
		got, o, err := p.page(step, request)
		if err != nil || got == nil {
			return o, err
		}
		listed, _ := got.at("runIds").([]any)
		runIds = append(runIds, listed...)
		done := obj("runIds", runIds)
		if hasCursor {
			done.set("cursor", cursor)
		}
		answer := outcome{kind: "answer", answer: done}
		follow := step.at("pages") == "follow"
		next, more := got.at("cursor").(string)
		if follow && len(listed) == 0 {
			return answer, nil
		}
		if follow && !more {
			return outcome{}, errors.New("a page of list-runs that is not empty carries no cursor")
		}
		if !more {
			return answer, nil
		}
		cursor, hasCursor = next, true
	}
}

// withKey is a copy of o with k set to v.
func withKey(o *object, k string, v any) *object {
	out := newObject()
	for _, key := range o.keys() {
		out.set(key, o.vals[key])
	}
	return out.set(k, v)
}
