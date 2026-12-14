package httpport_test

import (
	"encoding/json"
	"strings"
	"testing"

	"intx/httpport"
	"intx/internal/fixture"
)

func TestEveryEndpointVerdict(t *testing.T) {
	fixture.RunVectors(t, "transport/endpoints.jsonl", func(raw json.RawMessage) (json.RawMessage, error) {
		var given struct {
			Endpoint string `json:"endpoint"`
			Insecure bool   `json:"insecure"`
			CA       string `json:"ca"`
			Pin      string `json:"pin"`
		}
		if err := json.Unmarshal(raw, &given); err != nil {
			return nil, err
		}
		o := httpport.EndpointOptions{Insecure: given.Insecure, CA: given.CA, Pin: given.Pin}
		if refused := httpport.EndpointRefusal(given.Endpoint, o); refused != nil {
			return fixture.Refused(refused.Reason), nil
		}
		return fixture.Accepted, nil
	})
}

func TestNoMessageRepeatsUserinfo(t *testing.T) {
	for _, endpoint := range []string{"http://user:hunter2@localhost:8080", "HTTP://user:hunter2@LOCALHOST"} {
		if refused := httpport.EndpointRefusal(endpoint, httpport.EndpointOptions{}); strings.Contains(refused.Message, "hunter2") {
			t.Fatalf("%s: %s", endpoint, refused.Message)
		}
	}
}

func TestAClientIsRefusedWhenMade(t *testing.T) {
	if _, err := httpport.New(httpport.Options{BaseURL: "http://hub.lan", Token: "t"}); err == nil {
		t.Fatal("a client to http://hub.lan was made")
	}
	if _, err := httpport.New(httpport.Options{BaseURL: "http://hub.lan", Token: "t", Insecure: true}); err != nil {
		t.Fatal(err)
	}
}

func TestAClientRefusesAWebSocketEndpoint(t *testing.T) {
	for _, endpoint := range []string{"ws://localhost:8081", "wss://hub.example"} {
		if _, err := httpport.New(httpport.Options{BaseURL: endpoint, Token: "t"}); err == nil {
			t.Fatalf("a client to %s was made", endpoint)
		}
	}
}
