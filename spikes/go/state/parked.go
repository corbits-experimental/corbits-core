package state

// ReplacedHash is the hash the log held before the one the run is under, where
// the run's last event is the one that replaced it: whoever decides now is the
// first to under that hash.
func (s *Run) ReplacedHash() (string, bool) {
	if s.replacedSeq == 0 || s.replacedSeq != s.Head {
		return "", false
	}
	return *s.Status.PreviousHash, true
}

// ParkedGates are the open gates that parked the run as the cause of a decision
// came, whoever opened them. The state that decision is given already holds the
// hash it is made under: a gate is held against the one before that.
func (s *Run) ParkedGates() []Gate {
	under, replaced := s.ReplacedHash()
	if !replaced && s.Status.DirectorHash != nil {
		under = *s.Status.DirectorHash
	}
	var gates []Gate
	for _, g := range s.Gates {
		if g.Parked != nil && g.Parked.DirectorHash == under {
			gates = append(gates, g)
		}
	}
	return gates
}

// WentOnUnder is the hash a parked run last went on under, which it goes back
// to wherever that version is held: the code that parked it does not fit its
// log. A gate opened under another hash than the one the run is under is left
// from before, and says nothing of it.
func (s *Run) WentOnUnder() (string, bool) {
	if s.Status.DirectorHash == nil {
		return "", false
	}
	for _, g := range s.Gates {
		if g.Parked != nil && g.Parked.DirectorHash == *s.Status.DirectorHash {
			return g.Parked.WentOnHash, true
		}
	}
	return "", false
}
