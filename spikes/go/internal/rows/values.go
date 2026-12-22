package rows

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"

	"intx/blob"
	"intx/codec"
	"intx/httpport"
	"intx/jsonv"
	"intx/name"
	"intx/payload"
	"intx/port"
	"intx/wire"
)

type hexGiven struct {
	Hex string `json:"hex"`
}

func decoded(decode func([]byte) (any, error)) func(json.RawMessage) (any, error) {
	return on(func(given hexGiven) (any, error) {
		raw, err := hex.DecodeString(given.Hex)
		if err != nil {
			return nil, err
		}
		v, err := decode(raw)
		if fault, ok := errors.AsType[*codec.Error](err); ok {
			return refused(string(fault.Fault)), nil
		}
		return map[string]string{"jcs": string(jsonv.Canonical(v))}, err
	})
}

// valueOf reads a row's given as a value, keeping a lone surrogate.
func valueOf(raw json.RawMessage, f func(any) (any, error)) (any, error) {
	v, err := jsonv.Decode(raw)
	if err != nil {
		return nil, err
	}
	return f(v)
}

func roundTrip(v any) (any, error) {
	fromJSON, err := codec.DecodeJSON(codec.EncodeJSON(v))
	if err != nil {
		return nil, err
	}
	raw, err := codec.EncodeCBOR(v)
	if err != nil {
		return nil, err
	}
	fromCBOR, err := codec.DecodeCBOR(raw)
	if err != nil {
		return nil, err
	}
	a, b := string(jsonv.Canonical(fromJSON)), string(jsonv.Canonical(fromCBOR))
	if a != b {
		return nil, fmt.Errorf("JSON gives %s and CBOR %s", a, b)
	}
	return a, nil
}

type nameGiven struct {
	Grammar string `json:"grammar"`
	Value   string `json:"value"`
}

func (g nameGiven) refusal() *name.Refusal {
	switch g.Grammar {
	case "name":
		return name.NameRefusal(g.Value)
	case "pattern":
		return name.PatternRefusal(g.Value)
	}
	return name.WordPatternRefusal(g.Value)
}

func frame(given hexGiven) (any, error) {
	raw, err := hex.DecodeString(given.Hex)
	if err != nil {
		return nil, err
	}
	f, err := wire.Decode(raw)
	if err != nil {
		return refused("malformed"), nil
	}
	if again, err := wire.Encode(f); err != nil || !bytes.Equal(again, raw) {
		return nil, fmt.Errorf("the frame encodes back as %x (%v)", again, err)
	}
	body := hex.EncodeToString(f.Body)
	out := map[string]any{"type": f.Type, "id": f.ID}
	switch f.Type {
	case wire.Call:
		out["operation"], out["mediaType"], out["token"], out["body"] = f.Operation, f.MediaType, f.Token, body
	case wire.Answer:
		out["status"], out["mediaType"], out["body"] = f.Status, f.MediaType, body
	case wire.Data:
		out["bytes"] = body
	}
	return out, nil
}

// pieces reads at most chunk bytes at a time.
type pieces struct {
	io.Reader
	chunk int
}

func (p pieces) Read(b []byte) (int, error) { return p.Reader.Read(b[:min(len(b), p.chunk)]) }

func httpBytes(given struct {
	Head, Bytes string
	Chunk       int
}) (any, error) {
	head, err := hex.DecodeString(given.Head)
	if err != nil {
		return nil, err
	}
	rest, err := hex.DecodeString(given.Bytes)
	if err != nil {
		return nil, err
	}
	body, err := io.ReadAll(wire.Prefixed(head, bytes.NewReader(rest)))
	if err != nil {
		return nil, err
	}
	stream := pieces{bytes.NewReader(body), given.Chunk}
	read, err := wire.HeadOff(stream, len(head))
	if err != nil {
		return nil, err
	}
	left, err := io.ReadAll(stream)
	return map[string]string{"body": hex.EncodeToString(body), "head": hex.EncodeToString(read), "rest": hex.EncodeToString(left)}, err
}

type endpointGiven struct {
	Endpoint string `json:"endpoint"`
	Insecure bool   `json:"insecure"`
	CA       string `json:"ca"`
	Pin      string `json:"pin"`
}

func (g endpointGiven) refusal() *httpport.EndpointRefused {
	return httpport.EndpointRefusal(g.Endpoint, httpport.EndpointOptions{Insecure: g.Insecure, CA: g.CA, Pin: g.Pin})
}

func (r *Rows) values() map[string]func(json.RawMessage) (any, error) {
	return map[string]func(json.RawMessage) (any, error){
		"blobs.name": on(func(given struct{ Salt, Content string }) (any, error) {
			stored, err := hex.DecodeString(given.Salt + given.Content)
			return port.PutBlobResult{Blob: blob.Name(stored), Size: int64(len(given.Content) / 2)}, err
		}),
		"blobs.servedRange": total(func(given struct {
			Size  int64
			Range *port.ByteRange
		}) any {
			return blob.ServedRange(given.Size, given.Range)
		}),
		"value.size": on(func(given struct{ Raw string }) (any, error) {
			v, err := jsonv.Decode([]byte(given.Raw))
			text := jsonv.Canonical(v)
			return map[string]any{"jcs": string(text), "bytes": len(text), "spills": len(text) > payload.SpillOver}, err
		}),
		"codec.json.decode": decoded(codec.DecodeJSON),
		"codec.cbor.decode": decoded(codec.DecodeCBOR),
		"codec.cbor.encode": func(raw json.RawMessage) (any, error) {
			return valueOf(raw, func(v any) (any, error) {
				out, err := codec.EncodeCBOR(v)
				return map[string]string{"hex": hex.EncodeToString(out)}, err
			})
		},
		"codec.round-trip": func(raw json.RawMessage) (any, error) { return valueOf(raw, roundTrip) },
		"name.judge": total(func(given nameGiven) any {
			if refusal := given.refusal(); refusal != nil {
				return refused(string(refusal.Reason))
			}
			return "accepted"
		}),
		"name.message": total(func(given nameGiven) any {
			if refusal := given.refusal(); refusal != nil {
				return refusal.Message
			}
			return nil
		}),
		"name.word": total(func(given string) any {
			word, refusal := name.ParseWord(given)
			if refusal != nil {
				return refused(string(refusal.Reason))
			}
			return word
		}),
		"name.match": total(func(given struct{ Grammar, Pattern, Value string }) any {
			if given.Grammar == "name" {
				return name.MatchName(given.Pattern, given.Value)
			}
			return name.MatchWord(given.Pattern, given.Value)
		}),
		"transport.endpoint": total(func(given endpointGiven) any {
			if refusal := given.refusal(); refusal != nil {
				return refused(refusal.Reason)
			}
			return "accepted"
		}),
		"transport.endpoint-message": total(func(given endpointGiven) any {
			if refusal := given.refusal(); refusal != nil {
				return refusal.Message
			}
			return nil
		}),
		"transport.token": total(func(given string) any { return wire.IsBearerToken(given) }),
		"transport.frame": on(frame),
		"http.bytes":      on(httpBytes),
		"value.too-large": func(raw json.RawMessage) (any, error) { return tooLarge(raw) },
	}
}

func tooLarge(raw json.RawMessage) (any, error) {
	var given struct {
		Pad *struct {
			Path  string
			Chars int
		}
		Over *int
		Room int
	}
	if err := json.Unmarshal(raw, &given); err != nil {
		return nil, err
	}
	v, err := jsonv.Decode(raw)
	if err != nil {
		return nil, err
	}
	e, _ := payload.At(v, "/event").(map[string]any)
	if given.Pad != nil {
		e = payload.Padded(e, given.Pad.Path, strings.Repeat("x", given.Pad.Chars))
	}
	if why := payload.TooLarge(e, given.Over, given.Room); why != "" {
		return map[string]string{"tooLarge": why}, nil
	}
	return "fits", nil
}
