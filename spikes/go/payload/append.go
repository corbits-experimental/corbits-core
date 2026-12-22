package payload

import (
	"encoding/json"
	"errors"
	"fmt"

	"intx/event"
	"intx/port"
)

// ParseAppend checks raw as an append's request, every event of it a new
// one of the run it names and in the form a store holds.
func ParseAppend(c *event.Codec, raw json.RawMessage) (port.AppendRequest, error) {
	if err := c.CheckValue("AppendRequest", raw); err != nil {
		return port.AppendRequest{}, err
	}
	var req struct {
		port.AppendRequest
		Events []json.RawMessage `json:"events"`
	}
	if err := json.Unmarshal(raw, &req); err != nil {
		return port.AppendRequest{}, &event.Invalid{Issues: []string{err.Error()}}
	}
	out := req.AppendRequest
	out.Events = make([]event.Event, len(req.Events))
	for i, raw := range req.Events {
		e, err := c.ParseNewEvent(raw)
		if err == nil && e.RunID != out.RunID {
			err = fmt.Errorf("it names run %s, not %s", e.RunID, out.RunID)
		}
		if err == nil {
			if why := StoredForm(Of(e)); why != "" {
				err = errors.New(why)
			}
		}
		if err != nil {
			return port.AppendRequest{}, fmt.Errorf("events[%d]: %w", i, err)
		}
		out.Events[i] = e
	}
	if len(out.Events) > 0 && out.ExpectedSeq == nil {
		return port.AppendRequest{}, errors.New("an append with events must name expectedSeq")
	}
	return out, nil
}
