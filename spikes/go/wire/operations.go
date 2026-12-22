package wire

import (
	"bytes"
	"fmt"
	"io"
	"strings"

	"intx/event"
)

// HeadLength is the header that says how many bytes of a body are its head.
const HeadLength = "corbits-head-length"

// Operation is a port operation: who may call it, and how it is carried.
type Operation struct {
	Name   string `json:"operation"`
	Caller string `json:"caller"`
	Kind   string `json:"kind"`
}

// Operations are every operation of the stores and of work.
var Operations = []Operation{
	{"log-store.append", "executor", "unary"},
	{"log-store.read", "executor", "unary"},
	{"log-store.head", "executor", "unary"},
	{"log-store.list-runs", "node", "unary"},
	{"log-store.delete", "node", "unary"},
	{"lease.acquire", "executor", "unary"},
	{"lease.renew", "executor", "unary"},
	{"lease.release", "executor", "unary"},
	{"lease.retire", "node", "unary"},
	{"lease.holder", "node", "unary"},
	{"lease.abandoned", "node", "unary"},
	{"lease.listen", "node", "held"},
	{"inbox.push", "node", "unary"},
	{"inbox.pull", "executor", "held"},
	{"inbox.ack", "executor", "unary"},
	{"inbox.waiting", "node", "unary"},
	{"inbox.listen", "node", "held"},
	{"inbox.delete", "node", "unary"},
	{"inbox.close", "node", "unary"},
	{"blobs.put", "executor", "bytes-in"},
	{"blobs.get", "executor", "bytes-out"},
	{"blobs.stat", "executor", "unary"},
	{"blobs.delete", "node", "unary"},
	{"blobs.close", "node", "unary"},
	{"work.identity", "executor", "unary"},
	{"work.claim", "executor", "held"},
}

// Route is the path an operation is served at.
func Route(operation string) string {
	port, op, _ := strings.Cut(operation, ".")
	if port == "work" {
		return "/work/" + op
	}
	return "/ports/" + port + "/" + op
}

// Problem is the body of a refusal over HTTP.
type Problem struct {
	Error  string  `json:"error"`
	Detail *string `json:"detail,omitzero"`
}

type said struct {
	code   string
	status int
	error  string
}

var problems = []said{
	{"invalid-request", 400, "bad request"},
	{"no-such-run", 404, "no such run"},
	{"not-found", 404, "not found"},
	{"denied", 403, "denied"},
	{"run-ended", 409, "run ended"},
	{"run-exists", 409, "run exists"},
	{"run-deleted", 410, "run deleted"},
	{"run-busy", 409, "run busy"},
	{"unknown-module", 409, "unknown module"},
	{"unsupported-format", 409, "unsupported format"},
	{"too-large", 413, "too large"},
	{"run-live", 409, "run live"},
	{"value-in-use", 409, "value in use"},
	{"values-inline", 409, "values inline"},
	{"run-erased", 409, "run erased"},
	{"blob-not-held", 409, "blob not held"},
	{"run-closed", 409, "run closed"},
}

// ProblemOf is the status and body a failure is answered with. One of a
// code no caller is told is an internal error, with nothing said of it.
func ProblemOf(f event.Failure) (status int, body Problem) {
	for _, p := range problems {
		if p.code == f.Code {
			return p.status, Problem{p.error, &f.Message}
		}
	}
	return 500, Problem{Error: "internal error"}
}

// FailureOf reads a refusal's status and body back as the failure.
func FailureOf(status int, body Problem) event.Failure {
	f := event.Failure{Message: fmt.Sprintf("%s (%d)", body.Error, status)}
	if body.Detail != nil {
		f.Message = *body.Detail
	}
	for _, p := range problems {
		if p.status == status && p.error == body.Error {
			f.Code = p.code
		}
	}
	return f
}

// Prefixed is a body: a head, then bytes.
func Prefixed(head []byte, rest io.Reader) io.Reader {
	return io.MultiReader(bytes.NewReader(head), rest)
}

// HeadOff reads the head of length bytes off a body and leaves the rest in
// it to read.
func HeadOff(body io.Reader, length int) ([]byte, error) {
	head := make([]byte, length)
	if _, err := io.ReadFull(body, head); err != nil {
		return nil, fmt.Errorf("the body ended inside its %d-byte head: %w", length, err)
	}
	return head, nil
}
