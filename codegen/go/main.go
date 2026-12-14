// Command codegen reads each line of each file as a protocol Event with the
// generated types and prints one verdict a line, for scripts/codegen-check.ts:
//
//	<file>:<line> same       it parsed and wrote back the JSON value it read,
//	                         each number spelled as it was
//	<file>:<line> equal      it wrote back the same value, a number spelled
//	                         otherwise (`1` for `1.0`)
//	<file>:<line> changed    it parsed and wrote back another value
//	<file>:<line> refused    it did not parse
//
// With --given first, each line is a parse vector and the event read is its
// `given`, as written. Each verdict is followed by a tab and the detail. A
// protocol writer spells an integral number `3`, never `3.0`, so a golden log's events must be `same`.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"reflect"

	"interchange.local/codegen/protocol"
)

func main() {
	log.SetFlags(0)
	log.SetPrefix("codegen: ")
	paths := os.Args[1:]
	vectors := len(paths) > 0 && paths[0] == "--given"
	if vectors {
		paths = paths[1:]
	}
	for _, path := range paths {
		if err := printVerdicts(path, vectors); err != nil {
			log.Fatal(err)
		}
	}
}

// printVerdicts prints the verdict of each line of the file at path.
func printVerdicts(path string, vectors bool) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	lines := bufio.NewScanner(file)
	lines.Buffer(make([]byte, 1<<20), 1<<26)
	for n := 1; lines.Scan(); n++ {
		line := lines.Bytes()
		if len(bytes.TrimSpace(line)) == 0 {
			continue
		}
		if vectors {
			var vector struct{ Given json.RawMessage }
			if err := json.Unmarshal(line, &vector); err != nil {
				return err
			}
			line = vector.Given
		}
		fmt.Printf("%s:%d %s\n", path, n, verdict(line))
	}
	return lines.Err()
}

func verdict(line []byte) string {
	var event protocol.Event
	if err := json.Unmarshal(line, &event); err != nil {
		return "refused\t" + err.Error()
	}
	out, err := json.Marshal(event)
	if err != nil {
		return "refused\twriting back: " + err.Error()
	}
	switch {
	case reflect.DeepEqual(value(line, true), value(out, true)):
		return "same\t"
	case reflect.DeepEqual(value(line, false), value(out, false)):
		return "equal\t" + string(out)
	}
	return "changed\t" + string(out)
}

// value is the JSON value of b, each number as spelled or each a float64.
func value(b []byte, spelled bool) any {
	decoder := json.NewDecoder(bytes.NewReader(b))
	if spelled {
		decoder.UseNumber()
	}
	var v any
	if err := decoder.Decode(&v); err != nil {
		log.Fatal(err)
	}
	return v
}
