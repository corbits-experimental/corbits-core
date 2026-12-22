package scenario

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"

	"intx/executor"
	"intx/jsonv"
)

// expanded is a value with what a scenario writes short written out: each
// {"$repeat": [text, n]} the text n times, and each {"$bytes": hex,
// mediaType} bytes handed over there. A value with neither stays as
// written, its numbers too.
func expanded(raw json.RawMessage) (executor.Output, error) {
	out := executor.Output{JSON: raw}
	if !bytes.Contains(raw, []byte(`"$bytes"`)) && !bytes.Contains(raw, []byte(`"$repeat"`)) {
		return out, nil
	}
	v, err := jsonv.Decode(raw)
	if err != nil {
		return out, err
	}
	if v, err = expand(v, "", &out.Bytes); err != nil {
		return out, err
	}
	out.JSON = jsonv.Canonical(v)
	return out, nil
}

func expand(v any, at string, handed *[]executor.Bytes) (any, error) {
	switch v := v.(type) {
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			var err error
			if out[i], err = expand(item, fmt.Sprintf("%s/%d", at, i), handed); err != nil {
				return nil, err
			}
		}
		return out, nil
	case map[string]any:
		if repeat, ok := v["$repeat"].([]any); ok {
			var n int
			err := jsonv.Into(repeat[1], &n)
			return strings.Repeat(fmt.Sprint(repeat[0]), n), err
		}
		out := map[string]any{}
		for key, item := range v {
			var err error
			if out[key], err = expand(item, at+"/"+key, handed); err != nil {
				return nil, err
			}
		}
		if text, ok := v["$bytes"].(string); ok {
			content, err := hex.DecodeString(text)
			if err != nil {
				return nil, err
			}
			delete(out, "$bytes")
			*handed = append(*handed, executor.Bytes{
				At: at, MediaType: fmt.Sprint(v["mediaType"]), Size: new(int64(len(content))), Source: bytes.NewReader(content),
			})
		}
		return out, nil
	}
	return v, nil
}
