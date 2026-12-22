package executor

import "fmt"

// Parent is a director that starts others as children, which an executor
// holding it holds too.
type Parent interface{ Children() []Director }

// reachable are roots and every director reached from them, each ref and
// hash once, the roots first.
func reachable(roots []Director) []Director {
	var found []Director
	queue := append([]Director{}, roots...)
	for len(queue) > 0 {
		d := queue[0]
		queue = queue[1:]
		if at(found, d.Ref(), d.Hash()) != nil {
			continue
		}
		found = append(found, d)
		if p, ok := d.(Parent); ok {
			queue = append(queue, p.Children()...)
		}
	}
	return found
}

func at(directors []Director, ref, hash string) Director {
	for _, d := range directors {
		if d.Ref() == ref && d.Hash() == hash {
			return d
		}
	}
	return nil
}

// Registry resolves a run to the director it was decided by, among those
// held now and earlier versions of them, and else to the one held now under
// its ref. Two held now under one ref are refused.
func Registry(directors, previous []Director) (Directors, error) {
	current, earlier := reachable(directors), reachable(previous)
	byRef := map[string]Director{}
	for _, d := range current {
		if other, ok := byRef[d.Ref()]; ok {
			return nil, fmt.Errorf("two directors share ref %s: %s and %s", d.Ref(), other.Hash(), d.Hash())
		}
		byRef[d.Ref()] = d
	}
	return func(ref, hash string) Director {
		if d := at(current, ref, hash); hash != "" && d != nil {
			return d
		}
		if d := at(earlier, ref, hash); hash != "" && d != nil {
			return d
		}
		// A nil Director, not an interface holding one.
		if d, ok := byRef[ref]; ok {
			return d
		}
		return nil
	}, nil
}
