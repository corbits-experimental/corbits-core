package integrity

import (
	"encoding/json"
	"testing"

	"intx/crypt"
	"intx/payload"
)

func TestASignedLogSealedInTwoBatches(t *testing.T) {
	keys, err := crypt.SigningKeys()
	if err != nil {
		t.Fatal(err)
	}
	scheme := SHA256{Key: &keys, Verifies: true}
	log := make([]payload.Event, 4)
	for i := range log {
		log[i] = payload.Event{"v": json.Number("1"), "runId": "r", "seq": json.Number(string(rune('1' + i))), "kind": "checkpoint"}
	}
	early, err := scheme.Seal(t.Context(), nil, log[:2])
	if err != nil {
		t.Fatal(err)
	}
	late, err := scheme.Seal(t.Context(), early[1], log[2:])
	if err != nil {
		t.Fatal(err)
	}
	sealed := append(early, late...)
	trusted := []string{keyTag + keys.PublicKey}
	if _, _, broken, err := Verify(t.Context(), sealed, []Scheme{scheme}, &trusted); broken != nil || err != nil {
		t.Fatalf("a log sealed in two batches: %+v, %v", broken, err)
	}
	sealed[2]["runId"] = "another"
	if _, _, broken, _ := Verify(t.Context(), sealed, []Scheme{scheme}, &trusted); broken == nil || broken.Seq != 3 {
		t.Errorf("an edited third event: %+v", broken)
	}
}
