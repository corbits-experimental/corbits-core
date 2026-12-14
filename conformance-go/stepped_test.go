package main

import "testing"

func parsed(t *testing.T, raw string) any {
	t.Helper()
	v, err := parseJS([]byte(raw))
	if err != nil {
		t.Fatal(err)
	}
	return v
}

// A value is written back as JSON.stringify writes it: index keys first,
// the rest as first written, no HTML escaping, numbers as ECMAScript's.
func TestStringifyIsJavaScripts(t *testing.T) {
	cases := map[string]string{
		`{"b":1,"a":2,"10":3,"2":4,"b":5}`: `{"2":4,"10":3,"b":5,"a":2}`,
		`["<&>"," ",1e21,1.5e-7,-0]`:       `["<&>","` + " " + `",1e+21,1.5e-7,0]`,
		`{"s":"a\u0001\"\n"}`:              `{"s":"a\u0001\"\n"}`,
	}
	for raw, want := range cases {
		if got := text(parsed(t, raw)); got != want {
			t.Errorf("%s: got %s, want %s", raw, got, want)
		}
	}
}

// A mismatch is worded as the TypeScript runner words it.
func TestMatchWordsItsMismatch(t *testing.T) {
	s := newScope(nil, func() float64 { return 0 })
	s.names["run"] = "r-1"
	none := func(string, any) bool { return false }
	cases := []struct{ actual, expected, want string }{
		{`{"runId":"r-2","seq":1}`, `{"runId":{"$":"run"}}`, `/runId differs: expected {"$literal":"r-1"}, got "r-2"`},
		{`[1]`, `{"$exact":[1,2]}`, `answer is not a list of 2: expected [1,2], got [1]`},
		{`{"a":1}`, `{"b":{"$any":true}}`, `/b is absent: expected {"$any":true}, got nothing`},
		{`[3,1]`, `{"$set":[1,2]}`, `answer is not that set: expected {"$set":[1,2]}, got [3,1]`},
		{`{}`, `{"$nope":1}`, `unknown operator $nope`},
	}
	for _, c := range cases {
		err := s.match(parsed(t, c.actual), parsed(t, c.expected), "", none)
		if err == nil || err.Error() != c.want {
			t.Errorf("%s against %s: got %v, want %s", c.actual, c.expected, err, c.want)
		}
	}
	if err := s.match(parsed(t, `{"id":"x"}`), parsed(t, `{"id":{"$":"fresh"}}`), "", none); err != nil {
		t.Fatal(err)
	}
	if s.names["fresh"] != "x" {
		t.Errorf("a match keeps what it binds, got %v", s.names["fresh"])
	}
}

// What one row seals, the key pair it made opens.
func TestSealOpens(t *testing.T) {
	s := newScope(parsed(t, `{"keys":["me"]}`).(*object), func() float64 { return 0 })
	key, _ := s.lookup("me/publicKey")
	envelope, err := s.resolve(obj("$seal", obj("to", key, "plaintext", obj("utf8", "hi"), "aad", "a")))
	if err != nil {
		t.Fatal(err)
	}
	opened, err := s.resolve(obj("$asText", obj("$open", obj("key", "me", "envelope", envelope, "aad", "a"))))
	if err != nil || opened != "hi" {
		t.Fatalf("opened %v, %v", opened, err)
	}
	if _, err := s.resolve(obj("$open", obj("key", "me", "envelope", envelope, "aad", "b"))); err == nil {
		t.Error("an envelope opened under another aad")
	}
}

// The byte encodings and the sizes the request operators count.
func TestBytesAndSizes(t *testing.T) {
	s := newScope(nil, func() float64 { return 0 })
	got, err := s.resolve(parsed(t, `[{"$byteLength":{"fill":300}},{"$slice":[{"hex":"00010203"},1,-1]},{"$jcsSize":[{"b":"é","a":[1]}]}]`))
	if err != nil {
		t.Fatal(err)
	}
	if want := `[300,{"base64":"AQI="},18]`; text(got) != want {
		t.Errorf("got %s, want %s", text(got), want)
	}
	b, _ := decodeBytes(parsed(t, `{"fill":3,"offset":250}`))
	if string(b) != "\xfa\x00\x01" {
		t.Errorf("fill wraps at 251, got %v", b)
	}
}
