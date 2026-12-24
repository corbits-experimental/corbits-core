package durable

import (
	"bytes"
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"fmt"
	"slices"

	"intx/schema"
	"intx/state"
)

// recordShape is what each key of a step's record has to be, of its undo's
// too, as readable in durable-step.schema.json has it. How many of the keys
// there may be, and what no schema says, isReadable judges.
var recordShape = schema.MustCompile(fmt.Sprintf(`{"type":"object","properties":{
"n":{"type":"integer","minimum":1,"maximum":9007199254740991},
"timeoutMs":{"type":"integer","minimum":1,"maximum":%[1]d},
"idempotent":{"const":true},
"retry":{"type":"object","properties":{
	"attempts":{"type":"integer","minimum":1,"maximum":%[3]d},
	"backoffMs":{"type":"integer","minimum":0,"maximum":%[2]d},
	"maxBackoffMs":{"type":"integer","minimum":0,"maximum":%[2]d},
	"only":{"type":"array","items":{"type":"string"}},
	"unless":{"type":"array","items":{"type":"string"}}},"required":["attempts","backoffMs"]},
"call":{"type":"object","properties":{"tool":{"type":"string"},"with":{"type":"object"}},"required":["tool","with"]},
"op":{"type":"object","properties":{"module":{"type":"string"},"op":{"type":"string"}},"required":["module","op"]},
"child":{"type":"object","properties":{"director":{"type":"string"},"hash":{"type":"string"}},"required":["director"]},
"prompt":{"type":"object","properties":{
	"source":{"type":"object","properties":{"sourceId":{"type":"string"},"model":{"type":"string"}},"required":["sourceId"]},
	"instructions":{"type":"string"},"about":{"type":"string"}},"required":["source","instructions","about"]},
"gate":{"type":"object","properties":{"type":{"enum":["approval","answer"]}},"required":["type"]},
"signal":{"type":"object","properties":{"name":{"type":"string"},"of":{"type":"string"}},"required":["name"]},
"message":{"type":"object"},
"input":{"type":"object","properties":{"kind":{"type":"string"}},"required":["kind"]},
"sleep":{"type":"object","properties":{"ms":{"type":"integer","minimum":0,"maximum":%[1]d}},"required":["ms"]},
"until":{"type":"object","properties":{"at":{"type":"string"}},"required":["at"]},
"now":{"type":"object"},
"stop":{"type":"object"}}}`, longest.Milliseconds(), day.Milliseconds(), mostAttempts))

// undoKinds are the keys of what an undo may be, and kinds those of what any
// step asks for but the undo of another.
var (
	undoKinds = []string{"call", "op", "child"}
	kinds     = append(slices.Clone(undoKinds), "prompt", "gate", "signal", "message", "input", "sleep", "until", "now", "stop")
)

// recordOf reads the record of a step; ok is false where it is absent or
// cannot be read, which the engine and a reader have to judge alike: what is
// unreadable to one parks the run, and to the other is owed nothing. Its
// numbers are doubles, whoever wrote them.
func recordOf(st state.Step) (r record, ok bool) {
	if st.Input == nil {
		return record{}, false
	}
	raw, ok := st.Input.Value()
	if !ok {
		return record{}, false
	}
	raw, err := schema.Doubles(raw)
	if err != nil {
		return record{}, false
	}
	value, _ := schema.Decode(raw)
	keys, ok := value.(map[string]any)
	if _, placed := keys["n"]; !ok || !placed && isOwn(st.StepID) || !isReadable(keys) {
		return record{}, false
	}
	r = decoded[record](raw)
	if r.refused() != nil || r.Undo != nil && !r.isUndoing() && (r.Undo.asks.refused() != nil || r.Undo.refused() != nil) {
		return record{}, false
	}
	return r, true
}

// isReadable says whether a record has one kind, and each of its keys the
// type and the bounds it has to have.
func isReadable(keys map[string]any) bool {
	if len(recordShape.CheckValue(keys)) > 0 {
		return false
	}
	undo, hasUndo := keys["undo"]
	held, _ := undo.(map[string]any)
	switch _, n := kindOf(keys); n {
	case 0:
		// It may await the undo of another step.
		_, ok := held["step"].(string)
		return ok
	case 1:
		return !hasUndo || isReadableUndo(held)
	}
	return false
}

// isReadableUndo is isReadable for an undo, nil where it is no object.
func isReadableUndo(keys map[string]any) bool {
	for _, key := range []string{"n", "undo"} {
		if _, there := keys[key]; there {
			return false
		}
	}
	if as, there := keys["outputAs"]; there {
		if _, ok := as.(string); !ok {
			return false
		}
	}
	kind, n := kindOf(keys)
	return n == 1 && slices.Contains(undoKinds, kind) && len(recordShape.CheckValue(keys)) == 0
}

// kindOf is what a record asks for, and of how many kinds that is.
func kindOf(r map[string]any) (kind string, n int) {
	for _, key := range kinds {
		if _, there := r[key]; there {
			kind = key
			n++
		}
	}
	return kind, n
}

// isOwn says whether a step is one the function began, by its id: neither a
// stop nor an undo.
func isOwn(id string) bool { return id != stopStep && !isUndo(id) }

type object = map[string]json.RawMessage

func objectOf(raw json.RawMessage) (object, bool) {
	if !isObject(bytes.TrimSpace(raw)) {
		return nil, false
	}
	return decoded[object](raw), true
}

// decoded reads a value that was judged before. A key it does not need may
// be of any type, which is then as if absent, and one spelled as a key is but
// for its case is another.
func decoded[T any](raw json.RawMessage) (v T) {
	_ = jsonv2.Unmarshal(raw, &v, json.DefaultOptionsV1(), jsonv2.MatchCaseInsensitiveNames(false))
	return v
}

func isText(raw json.RawMessage) bool { return len(raw) > 0 && raw[0] == '"' }
