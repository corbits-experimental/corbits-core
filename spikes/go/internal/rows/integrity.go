package rows

import (
	"context"
	"errors"

	"intx/crypt"
	"intx/integrity"
	"intx/payload"
)

// shaScheme answers the sha256 scheme's rows: the one thing each asks of
// the events it gives.
func shaScheme(given struct {
	SigningKey *crypt.KeyPair
	Crypto     bool
	Trusted    *[]string
}, _ []payload.Event, v any) (any, error) {
	ctx := context.Background()
	asked := v.(map[string]any)
	scheme := integrity.SHA256{Key: given.SigningKey, Verifies: given.Crypto}
	one := func(key string) payload.Event { return asked[key].(map[string]any) }
	switch {
	case asked["bytes"] != nil:
		return map[string]string{"utf8": string(scheme.Bytes(one("bytes")))}, nil
	case asked["link"] != nil:
		return scheme.Link(one("link")), nil
	case asked["seal"] != nil:
		sealed, err := scheme.Seal(ctx, nil, eventsAt(v, "/seal"))
		out := make([]map[string]any, len(sealed))
		for i, e := range sealed {
			out[i] = map[string]any{"prev": e["prev"], "link": scheme.Link(e)}
			if e["proof"] != nil {
				out[i]["proof"] = e["proof"]
			}
		}
		return out, err
	case asked["verify"] != nil:
		signers, broken, err := scheme.Verify(ctx, eventsAt(v, "/verify"))
		if broken != nil {
			return map[string]any{"ok": false, "index": broken.Seq - 1}, err
		}
		return map[string]any{"ok": true, "signers": named(signers)}, err
	case asked["verifyLog"] != nil:
		scheme.Verifies = true
		_, signers, broken, err := integrity.Verify(ctx, eventsAt(v, "/verifyLog"), []integrity.Scheme{scheme}, given.Trusted)
		if broken != nil {
			return map[string]any{"ok": false, "seq": broken.Seq}, err
		}
		return map[string]any{"ok": true, "signers": named(signers)}, err
	}
	return nil, errors.New("the row asks nothing of the scheme")
}

// named are signers as a row writes them, null for an event none signed.
func named(signers []string) []any {
	keys := make([]any, len(signers))
	for i, key := range signers {
		if key != "" {
			keys[i] = key
		}
	}
	return keys
}
