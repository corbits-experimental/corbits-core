package main

// The runner side of the stdio contract for conversations (stepped/wire.ts
// and stdio.ts): JSON Lines, a request a line on the testee's stdin and a
// reply a line on its stdout, each carrying its request's id. Replies to
// calls may come in any order, so one goroutine reads every reply and
// hands it to whoever waits on its id; a call's {"reading": true} says
// the port has asked for the bytes it will be fed.

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"os/exec"
	"sync"
	"time"
)

// waiter is one request's reply, once `done` is closed.
type waiter struct {
	id      int
	done    chan struct{}
	reading chan struct{}
	once    sync.Once
	reply   *object
}

// outcome is what a call came to: an answer, a refusal by the codes it may
// be, or unsupported, which skips the row.
type outcome struct {
	answer      any
	refused     []string
	unsupported string
	kind        string
}

type wireTestee struct {
	cmd     *exec.Cmd
	in      io.WriteCloser
	mu      sync.Mutex
	next    int
	waiting map[int]*waiter
	exited  bool
	// The injected clock, in ms since the epoch: where `open` put it,
	// moved only by `advance`; nil while the row runs on real time.
	clock *float64
}

func startWire(command string) (*wireTestee, error) {
	cmd := exec.Command("sh", "-c", command)
	cmd.Stderr = os.Stderr
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	t := &wireTestee{cmd: cmd, in: in, waiting: map[int]*waiter{}}
	go t.read(out)
	return t, nil
}

func (t *wireTestee) read(out io.Reader) {
	scanner := bufio.NewScanner(out)
	scanner.Buffer(make([]byte, 1<<20), 1<<28)
	for scanner.Scan() {
		value, err := parseJS(scanner.Bytes())
		reply, isObject := value.(*object)
		if err != nil || !isObject {
			continue
		}
		t.settle(int(toNumber(reply.at("id"))), reply)
	}
	// A testee that exits answers nothing more: every request still
	// waiting, and every one sent after, is answered as broken.
	t.mu.Lock()
	t.exited = true
	held := t.waiting
	t.waiting = map[int]*waiter{}
	t.mu.Unlock()
	for _, w := range held {
		w.reply = obj("id", float64(w.id), "error", "the testee exited")
		close(w.done)
	}
}

func (t *wireTestee) settle(id int, reply *object) {
	t.mu.Lock()
	w := t.waiting[id]
	if _, reading := reply.get("reading"); !reading {
		delete(t.waiting, id)
	}
	t.mu.Unlock()
	if w == nil {
		return
	}
	if _, reading := reply.get("reading"); reading {
		w.once.Do(func() { close(w.reading) })
		return
	}
	w.reply = reply
	close(w.done)
}

// send writes one request, its fields after id and op in order.
func (t *wireTestee) send(op string, fields ...any) *waiter {
	t.mu.Lock()
	t.next++
	w := &waiter{id: t.next, done: make(chan struct{}), reading: make(chan struct{})}
	request := obj(append([]any{"id", float64(w.id), "op", op}, fields...)...)
	if t.exited {
		w.reply = obj("id", float64(w.id), "error", "the testee exited")
		close(w.done)
	} else {
		t.waiting[w.id] = w
	}
	t.mu.Unlock()
	if _, err := io.WriteString(t.in, text(request)+"\n"); err != nil {
		t.settle(w.id, obj("error", err.Error()))
	}
	return w
}

// ask sends a request that is answered before the next is sent, and
// answers its "ok".
func (t *wireTestee) ask(op string, fields ...any) (any, error) {
	w := t.send(op, fields...)
	<-w.done
	if why, failed := w.reply.get("error"); failed {
		return nil, fmt.Errorf("the testee could not %s: %s", op, jsString(why))
	}
	if ok, held := w.reply.get("ok"); held {
		return ok, nil
	}
	return nil, nil
}

func (t *wireTestee) open(port string, clock string) (any, error) {
	t.clock = nil
	fields := []any{"port", port}
	if clock != "" {
		at, err := time.Parse(time.RFC3339Nano, clock)
		if err != nil {
			return nil, err
		}
		ms := float64(at.UnixMilli())
		t.clock = &ms
		fields = append(fields, "clock", clock)
	}
	ok, err := t.ask("open", fields...)
	if o, isObject := ok.(*object); isObject {
		return o.at("fixture"), err
	}
	return absent, err
}

func (t *wireTestee) advance(ms float64) error {
	if _, err := t.ask("advance", "ms", ms); err != nil {
		return err
	}
	if t.clock != nil {
		*t.clock += ms
	}
	return nil
}

func (t *wireTestee) now() float64 {
	if t.clock != nil {
		return *t.clock
	}
	return float64(time.Now().UnixMilli())
}

// call starts a call and leaves it running; its reply is its waiter's.
func (t *wireTestee) call(handle, operation string, request, bytes any, aborted, fed bool) *waiter {
	return t.send("call", "handle", handle, "operation", operation, "request", request, "bytes", bytes, "aborted", aborted, "fed", fed)
}

// cancel aborts a call's signal; like the TypeScript runner it does not
// wait for the testee to say so.
func (t *wireTestee) cancel(w *waiter) { t.send("cancel", "call", float64(w.id)) }

// outcomeOf waits for a call's reply and reads it as an outcome.
func outcomeOf(w *waiter) outcome {
	<-w.done
	r := w.reply
	if answer, ok := r.get("answer"); ok {
		return outcome{kind: "answer", answer: answer}
	}
	if why, ok := r.get("unsupported"); ok {
		return outcome{kind: "unsupported", unsupported: jsString(why)}
	}
	if refused, ok := r.at("refused").(*object); ok {
		codes := []string{jsString(refused.at("code"))}
		or, _ := refused.at("or").([]any)
		for _, one := range or {
			codes = append(codes, jsString(one))
		}
		return outcome{kind: "refused", refused: codes}
	}
	if why, ok := r.get("error"); ok {
		return outcome{kind: "unsupported", unsupported: "the testee broke: " + jsString(why)}
	}
	return outcome{kind: "unsupported", unsupported: "the testee answered a call with no outcome"}
}

// end closes the testee's input, so it exits, and waits for it.
func (t *wireTestee) end() {
	_ = t.in.Close()
	_ = t.cmd.Wait()
}
