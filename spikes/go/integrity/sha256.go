package integrity

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"strings"

	"intx/crypt"
	"intx/jsonv"
	"intx/payload"
)

const (
	shaTag = "sha256"
	keyTag = "ed25519-"
)

// SHA256 links events by SHA-256 and, given a Key, signs each with Ed25519.
// Verifies says it checks proofs; without it an event that carries one is
// refused, since nothing here can say whether it holds.
type SHA256 struct {
	Key      *crypt.KeyPair
	Verifies bool
}

func (SHA256) ID() string { return shaTag }

// Bytes are what an event's link is the hash of.
func (SHA256) Bytes(e payload.Event) []byte { return jsonv.Canonical(Content(e)) }

// Link is an event's own link, which the event after it carries as prev.
func (s SHA256) Link(e payload.Event) string {
	sum := sha256.Sum256(s.Bytes(e))
	return shaTag + "-" + hex.EncodeToString(sum[:])
}

func (s SHA256) after(head payload.Event) string {
	if head == nil {
		return shaTag + "-" + strings.Repeat("0", 2*sha256.Size)
	}
	return s.Link(head)
}

// statement is what a proof signs: an event's link, named as an event's.
func statement(link string) []byte { return []byte("intx-event:" + link) }

func (s SHA256) Seal(_ context.Context, head payload.Event, events []payload.Event) ([]payload.Event, error) {
	prev, out := s.after(head), make([]payload.Event, len(events))
	for i, e := range events {
		out[i] = linked(e, prev)
		prev = s.Link(out[i])
		if s.Key == nil {
			continue
		}
		sig, err := crypt.Sign(s.Key.PrivateKey, statement(prev))
		if err != nil {
			return nil, err
		}
		out[i]["proof"] = map[string]any{"key": keyTag + s.Key.PublicKey, "sig": base64.StdEncoding.EncodeToString(sig)}
	}
	return out, nil
}

func (s SHA256) Verify(_ context.Context, events []payload.Event) ([]string, *Broken, error) {
	prev, signers := s.after(nil), make([]string, len(events))
	for i, e := range events {
		why := ""
		given, _ := e["prev"].(string)
		link := s.Link(e)
		proof, signed := e["proof"].(map[string]any)
		switch {
		case given == "":
			why = "it carries no prev"
		case !strings.HasPrefix(given, shaTag+"-"):
			why = "its prev is not a sha256 link"
		case given != prev:
			why = "its prev is not the hash of the event before it"
		case signed && !s.Verifies:
			why = "its proof cannot be checked without a crypto port"
		case signed && !holds(proof, link):
			why = "its proof does not hold"
		}
		if why != "" {
			return nil, &Broken{int64(i + 1), why}, nil
		}
		if signed {
			signers[i], _ = proof["key"].(string)
		}
		prev = link
	}
	return signers, nil, nil
}

// holds says whether a proof is its key's signature of a link; a proof
// that is not one at all does not hold.
func holds(proof map[string]any, link string) bool {
	key, _ := proof["key"].(string)
	text, _ := proof["sig"].(string)
	public, tagged := strings.CutPrefix(key, keyTag)
	sig, err := base64.StdEncoding.DecodeString(text)
	if !tagged || err != nil {
		return false
	}
	ok, err := crypt.Verify(public, statement(link), sig)
	return ok && err == nil
}
