package protocol

import (
	"encoding/json"
	"fmt"
)

// Result is what an outcome holds: an output, or the failure in its place.
// The schema writes it as an anyOf of two closed objects told apart by
// `ok`, which go-jsonschema would type as any value.
type Result[O any] struct {
	Output *O
	Error  *Failure
}

func (r *Result[O]) UnmarshalJSON(b []byte) error {
	var keys map[string]json.RawMessage
	if err := json.Unmarshal(b, &keys); err != nil {
		return err
	}
	var ok *bool
	if err := json.Unmarshal(keys["ok"], &ok); err != nil || ok == nil {
		return fmt.Errorf("Result: ok: must be true or false")
	}
	name := "error"
	if *ok {
		name = "output"
	}
	held, has := keys[name]
	if !has || len(keys) != 2 {
		return fmt.Errorf("Result: ok %t goes with %s and nothing else", *ok, name)
	}
	*r = Result[O]{}
	if *ok {
		r.Output = new(O)
		return json.Unmarshal(held, r.Output)
	}
	r.Error = new(Failure)
	return json.Unmarshal(held, r.Error)
}

func (r Result[O]) MarshalJSON() ([]byte, error) {
	if r.Error != nil {
		return json.Marshal(struct {
			Error *Failure `json:"error"`
			Ok    bool     `json:"ok"`
		}{r.Error, false})
	}
	return json.Marshal(struct {
		Ok     bool `json:"ok"`
		Output *O   `json:"output"`
	}{true, r.Output})
}
