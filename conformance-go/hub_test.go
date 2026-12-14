package main

// The HTTP target against the TypeScript hub over localhost, through its
// control channel: a start, a refusal by code, a raw answer, a store call.
// Skipped where bun is absent.

import (
	"context"
	"os/exec"
	"strings"
	"testing"
)

func asJS(t *testing.T, raw string) any {
	t.Helper()
	v, err := parseJS([]byte(raw))
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func TestHubTarget(t *testing.T) {
	if _, err := exec.LookPath("bun"); err != nil {
		t.Skip("bun is not installed")
	}
	h, err := startHub("bun ../tests/hub/src/conversations/control.ts")
	if err != nil {
		t.Fatal(err)
	}
	defer h.close()
	if err := h.open(""); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	start := `{"method":"POST","path":"/runs","body":{"directorRef":"p","trigger":{"type":"manual","payload":null}}}`
	got := h.call(ctx, "request", asJS(t, start), nil)
	answer, _ := got.answer.(*object)
	if answer == nil || answer.at("status") != float64(201) {
		t.Fatalf("start answered %v", got)
	}
	runID := jsString(answer.at("body").(*object).at("runId"))
	erase := `{"as":"alice","method":"POST","path":["/runs/","` + runID + `","/erase"]}`
	if got := h.call(ctx, "request", asJS(t, erase), nil); got.kind != "refused" || got.refused[0] != "forbidden" {
		t.Fatalf("alice's erase answered %v", got)
	}
	raw := h.call(ctx, "request", asJS(t, `{"as":null,"method":"GET","path":"/runs","raw":true}`), nil).answer.(*object)
	if raw.at("code") != "unauthorized" || strings.Contains(jsString(raw.at("text")), "token") {
		t.Fatalf("an unauthenticated read answered %v", text(raw))
	}
	pulled := h.call(ctx, "inbox-pull", asJS(t, `{"runId":"`+runID+`","max":1}`), nil)
	if list, ok := pulled.answer.([]any); !ok || len(list) != 0 {
		t.Fatalf("the inbox answered %v", pulled)
	}
}
