package crypt

import "testing"

// The rows give keys of their own; these are keys made here.

func TestSignaturesOfFreshKeys(t *testing.T) {
	mine, err := SigningKeys()
	if err != nil {
		t.Fatal(err)
	}
	other, err := SigningKeys()
	if err != nil {
		t.Fatal(err)
	}
	sig, err := Sign(mine.PrivateKey, []byte("said"))
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name, public, content string
		want                  bool
	}{
		{"what was signed", mine.PublicKey, "said", true},
		{"other content", mine.PublicKey, "unsaid", false},
		{"another key", other.PublicKey, "said", false},
	} {
		if ok, err := Verify(c.public, []byte(c.content), sig); err != nil || ok != c.want {
			t.Errorf("%s: verified %v, %v", c.name, ok, err)
		}
	}
}

func TestEnvelopesOfFreshKeys(t *testing.T) {
	keys, err := SealingKeys()
	if err != nil {
		t.Fatal(err)
	}
	first, err := Seal(keys.PublicKey, []byte("secret"), "run-1")
	if err != nil {
		t.Fatal(err)
	}
	second, err := Seal(keys.PublicKey, []byte("secret"), "run-1")
	if err != nil {
		t.Fatal(err)
	}
	if first == second {
		t.Error("two seals of one value are the same envelope")
	}
	if got, err := Open(keys.PrivateKey, first, "run-1"); err != nil || string(got) != "secret" {
		t.Errorf("opened %q, %v", got, err)
	}
	if _, err := Open(keys.PrivateKey, first, "run-2"); err == nil {
		t.Error("an envelope opened in another run")
	}
}
