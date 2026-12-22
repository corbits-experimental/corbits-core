# Every role: event

Generated from the rule records. Do not edit. Protocol 0.48.0.

## Contents

- [event.envelope](#eventenvelope)
- [event.causation](#eventcausation)
- [event.time](#eventtime)
- [event.depth](#eventdepth)
- [event.integer](#eventinteger)
- [event.number](#eventnumber)
- [event.optional](#eventoptional)

## event.envelope

<a id="event.envelope"></a>
**event.envelope** · MUST · rows — Every event is an `Event`:

```ts
type Event = {
  v: 1; // the format, FORMAT, set by the writer
  runId: RunId;
  seq: number; // 1-based, strictly increasing by exactly 1 per run
  id: EventId;
  at: IsoTime; // assigned by the executor; the store keeps it as given
  causationId?: EventId; // why this event exists, see below
  actor: { executorId: ExecutorId; lease: number }; // lease: an integer ≥ 1
  kind: string; // discriminator, see
  data: unknown; // kind-specific payload, see
  prev?: string; // the link to the event before it, from an integrity scheme
  proof?: Proof; // its node's proof, from a signing scheme
  blobs?: BlobEntry[]; // the values of `data` held in the run's blobs
};
```

Example `parse/refused.jsonl#data-missing`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 3,
    "id": "e3",
    "at": "2026-11-24T10:00:02.000Z",
    "causationId": "e1",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "checkpoint"
  },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="event.envelope.schema"></a>
**event.envelope.schema** · MUST · rows — `Envelope` is the schema of the fields of [event.envelope](#event.envelope).

Example `parse/wire-shapes.jsonl#envelope-whole`:

```json
{
  "given": {
    "shape": "Envelope",
    "value": {
      "v": 1,
      "runId": "r",
      "seq": 1,
      "id": "e",
      "at": "2026-11-24T10:00:00.000Z",
      "causationId": "c",
      "actor": { "executorId": "x", "lease": 1 },
      "prev": "p",
      "proof": { "key": "k", "sig": "s" },
      "blobs": [
        {
          "path": "/a",
          "blob": "sha256-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "size": 1
        }
      ]
    }
  },
  "answer": "accepted"
}
```

<a id="event.envelope.closed"></a>
**event.envelope.closed** · MUST · rows — The envelope, `actor` and `proof` take exactly the keys named here.

Example `parse/refused.jsonl#an-unknown-envelope-key`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 3,
    "id": "e3",
    "at": "2026-11-24T10:00:02.000Z",
    "causationId": "e1",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "checkpoint",
    "data": { "message": "x" },
    "extra": 1
  },
  "answer": { "refused": { "code": "shape" } }
}
```

## event.causation

<a id="event.causation.required"></a>
**event.causation.required** · MUST · rows — `causationId` is required on two classes and absent on the rest: an outcome names its intent, and every decision but `run.started` and the node's `values.erased` names the cause it was decided on.

Example `parse/refused.jsonl#no-causationid-on-a-kernel-outcome`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 3,
    "id": "e3",
    "at": "2026-11-24T10:00:02.000Z",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "outcome.tools.list",
    "data": {
      "intentId": "i",
      "result": { "ok": true, "output": { "tools": [] } }
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="event.causation.cause"></a>
**event.causation.cause** · MUST · rows — The cause a decision names is `run.started` itself for the `started` decision, the input or outcome event otherwise.

<a id="event.causation.none"></a>
**event.causation.none** · MUST · rows — `run.started`, `values.erased`, intents and inputs carry no `causationId`, and the format refuses one on them: `parseEvent`, a store and the JSON Schema refuse it.

Example `parse/refused.jsonl#causationid-on-run-started`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 1,
    "id": "e1",
    "at": "2026-11-24T10:00:02.000Z",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "run.started",
    "data": {
      "directorRef": "x",
      "trigger": { "type": "manual", "payload": null }
    },
    "causationId": "e0"
  },
  "answer": { "refused": { "code": "shape" } }
}
```

Why: their shapes do not take the key.

<a id="event.causation.format"></a>
**event.causation.format** · MUST · rows — `parseEvent` takes a decision that names no `causationId`: that a decision names its cause is the transition rule `decision-caused`, which `validateTransition` judges, not the format.

Example `parse/valid.jsonl#a-decision-without-causationid-the-format-takes-it`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 3,
    "id": "e3",
    "at": "2026-11-24T10:00:02.000Z",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "checkpoint",
    "data": { "message": "x" }
  },
  "answer": "accepted"
}
```

## event.time

<a id="event.time"></a>
**event.time** · MUST · rows — `IsoTime` is the one spelling of a time anywhere in the protocol: a UTC instant as `Date.prototype.toISOString` writes it, `YYYY-MM-DDTHH:MM:SS[.fraction]Z`.

Example `parse/refused.jsonl#a-time-with-an-offset`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 3,
    "id": "e3",
    "at": "2026-11-24T10:00:02+00:00",
    "causationId": "e1",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "checkpoint",
    "data": { "message": "x" }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="event.time.positions"></a>
**event.time.positions** · MUST · rows — Every `at`, `fireAt` and lease `expiresAt` is an `IsoTime`.

Why: so any node orders and parses them alike.

<a id="event.time.instant"></a>
**event.time.instant** · MUST · rows — An `IsoTime` names the instant its fields spell, counted in milliseconds since 1970-01-01T00:00:00Z; times are compared by that instant, never as text.

Example `clock/instants.jsonl#a-timer-at`:

```json
{ "given": { "iso": "2026-11-24T10:01:00.000Z" }, "answer": 1795514460000 }
```

## event.depth

<a id="event.depth.max"></a>
**event.depth.max** · MUST · rows

Type: [`MAX_DEPTH`](../../EXPORTS.md)

Example `protocol/constants.jsonl#format-1`:

```json
{
  "given": {},
  "answer": {
    "format": 1,
    "maxDepth": 64,
    "maxEventBytes": 262144,
    "maxBlobBytes": 67108864,
    "spillOverBytes": 16384,
    "viewNames": [
      "status",
      "steps",
      "conversation",
      "inFlight",
      "gates",
      "signals",
      "timers",
      "children",
      "messages",
      "usage",
      "isolation",
      "tools"
    ],
    "headLength": "corbits-head-length"
  }
}
```

<a id="event.depth.parse"></a>
**event.depth.parse** · MUST · rows — `parseEvent` refuses an event nested deeper than `MAX_DEPTH`, measuring it without recursion.

Example `parse/refused.jsonl#an-event-nesting-65-arrays-and-objects-deep`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 1,
    "id": "e1",
    "at": "2026-11-24T10:00:00.000Z",
    "actor": { "executorId": "hub", "lease": 1 },
    "kind": "run.started",
    "data": {
      "directorRef": "report",
      "trigger": {
        "type": "manual",
        "payload": [
          [
            [
              [
                [
                  [
                    [
                      [
                        [
                          [
                            [
                              [
                                [
                                  [
                                    [
                                      [
                                        [
                                          [
                                            [
                                              [
                                                [
                                                  [
                                                    [
                                                      [
                                                        [
                                                          [
                                                            [
                                                              [
                                                                [
                                                                  [
                                                                    [
                                                                      [
                                                                        [
                                                                          [
                                                                            [
                                                                              [
                                                                                [
                                                                                  [
                                                                                    [
                                                                                      [
                                                                                        [
                                                                                          [
                                                                                            [
                                                                                              [
                                                                                                [
                                                                                                  [
                                                                                                    [
                                                                                                      [
                                                                                                        [
                                                                                                          [
                                                                                                            [
                                                                                                              [
                                                                                                                [
                                                                                                                  [
                                                                                                                    [
                                                                                                                      [
                                                                                                                        [
                                                                                                                          [
                                                                                                                            [
                                                                                                                              [
                                                                                                                                [
                                                                                                                                  []
                                                                                                                                ]
                                                                                                                              ]
                                                                                                                            ]
                                                                                                                          ]
                                                                                                                        ]
                                                                                                                      ]
                                                                                                                    ]
                                                                                                                  ]
                                                                                                                ]
                                                                                                              ]
                                                                                                            ]
                                                                                                          ]
                                                                                                        ]
                                                                                                      ]
                                                                                                    ]
                                                                                                  ]
                                                                                                ]
                                                                                              ]
                                                                                            ]
                                                                                          ]
                                                                                        ]
                                                                                      ]
                                                                                    ]
                                                                                  ]
                                                                                ]
                                                                              ]
                                                                            ]
                                                                          ]
                                                                        ]
                                                                      ]
                                                                    ]
                                                                  ]
                                                                ]
                                                              ]
                                                            ]
                                                          ]
                                                        ]
                                                      ]
                                                    ]
                                                  ]
                                                ]
                                              ]
                                            ]
                                          ]
                                        ]
                                      ]
                                    ]
                                  ]
                                ]
                              ]
                            ]
                          ]
                        ]
                      ]
                    ]
                  ]
                ]
              ]
            ]
          ]
        ]
      }
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="event.depth.schema"></a>
**event.depth.schema** · MUST · rows — JSON Schema bounds no depth; the vectors pin the bound (`parse/valid.jsonl` at 64, `parse/refused.jsonl` at 65).

Example `parse/refused.jsonl#an-event-nesting-65-arrays-and-objects-deep`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 1,
    "id": "e1",
    "at": "2026-11-24T10:00:00.000Z",
    "actor": { "executorId": "hub", "lease": 1 },
    "kind": "run.started",
    "data": {
      "directorRef": "report",
      "trigger": {
        "type": "manual",
        "payload": [
          [
            [
              [
                [
                  [
                    [
                      [
                        [
                          [
                            [
                              [
                                [
                                  [
                                    [
                                      [
                                        [
                                          [
                                            [
                                              [
                                                [
                                                  [
                                                    [
                                                      [
                                                        [
                                                          [
                                                            [
                                                              [
                                                                [
                                                                  [
                                                                    [
                                                                      [
                                                                        [
                                                                          [
                                                                            [
                                                                              [
                                                                                [
                                                                                  [
                                                                                    [
                                                                                      [
                                                                                        [
                                                                                          [
                                                                                            [
                                                                                              [
                                                                                                [
                                                                                                  [
                                                                                                    [
                                                                                                      [
                                                                                                        [
                                                                                                          [
                                                                                                            [
                                                                                                              [
                                                                                                                [
                                                                                                                  [
                                                                                                                    [
                                                                                                                      [
                                                                                                                        [
                                                                                                                          [
                                                                                                                            [
                                                                                                                              [
                                                                                                                                [
                                                                                                                                  []
                                                                                                                                ]
                                                                                                                              ]
                                                                                                                            ]
                                                                                                                          ]
                                                                                                                        ]
                                                                                                                      ]
                                                                                                                    ]
                                                                                                                  ]
                                                                                                                ]
                                                                                                              ]
                                                                                                            ]
                                                                                                          ]
                                                                                                        ]
                                                                                                      ]
                                                                                                    ]
                                                                                                  ]
                                                                                                ]
                                                                                              ]
                                                                                            ]
                                                                                          ]
                                                                                        ]
                                                                                      ]
                                                                                    ]
                                                                                  ]
                                                                                ]
                                                                              ]
                                                                            ]
                                                                          ]
                                                                        ]
                                                                      ]
                                                                    ]
                                                                  ]
                                                                ]
                                                              ]
                                                            ]
                                                          ]
                                                        ]
                                                      ]
                                                    ]
                                                  ]
                                                ]
                                              ]
                                            ]
                                          ]
                                        ]
                                      ]
                                    ]
                                  ]
                                ]
                              ]
                            ]
                          ]
                        ]
                      ]
                    ]
                  ]
                ]
              ]
            ]
          ]
        ]
      }
    }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

## event.integer

<a id="event.integer.json"></a>
**event.integer.json** · MUST · rows — `v`, `seq` and every other integer the format or the wire carries is a JSON number.

Example `parse/refused.jsonl#seq-an-integer-position-holding-a-string`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": "3",
    "id": "e3",
    "at": "2026-11-24T10:00:02.000Z",
    "causationId": "e1",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "checkpoint",
    "data": { "message": "x" }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

<a id="event.integer.written"></a>
**event.integer.written** · MUST · rows — A writer writes an integer without a fraction or an exponent (`3`, never `3.0` or `3e0`), as `JSON.stringify` does.

Example `codec/json.jsonl#integers-spelled-3-0-and-3e0-are-written-back-3-without-a`:

```json
{
  "given": { "hex": "7b22736571223a332e302c226c65617365223a3365307d" },
  "answer": { "jcs": "{\"lease\":3,\"seq\":3}" }
}
```

<a id="event.integer.read"></a>
**event.integer.read** · MUST · rows — A reader accepts any JSON number whose value is an integer within the safe-integer range, ±(2^53 − 1), `3.0` and `3e0` among them, as JSON Schema's `integer` and `parseEvent` do.

Example `parse/valid.jsonl#integers-spelled-with-a-fraction-or-an-exponent`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 1,
    "id": "e1",
    "at": "2026-11-24T10:00:00.000Z",
    "actor": { "executorId": "hub", "lease": 1 },
    "kind": "run.started",
    "data": {
      "directorRef": "x",
      "trigger": { "type": "manual", "payload": null }
    }
  },
  "answer": "accepted"
}
```

<a id="event.integer.unsafe"></a>
**event.integer.unsafe** · MUST · rows — `parseEvent` refuses an integer beyond the safe-integer range, and the JSON Schema bounds every integer with `minimum` and `maximum`.

Example `parse/refused.jsonl#seq-at-2-53-beyond-the-safe-integer-range`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 9007199254740992,
    "id": "e3",
    "at": "2026-11-24T10:00:02.000Z",
    "causationId": "e1",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "checkpoint",
    "data": { "message": "x" }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

Why: Beyond that range a double no longer holds every integer, so readers in two languages could read two values.

<a id="event.integer.positions"></a>
**event.integer.positions** · MUST · rows — The integer positions are every number the format or a body names and does not leave to a payload:

| where        | positions                                                                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the envelope | `v`, `seq` and `actor.lease`                                                                                                                                        |
| events       | an attempt, a timer's and a step's counts and times in milliseconds (`scheduleToStartMs`, `retryAfterMs`, `fromSeq`, `toSeq`, `size`, `conversation`, token counts) |
| bodies       | `expectedSeq`, `lease`, `ttlMs`, `fromSeq`, `limit`, `max`, `waitMs` and `format`                                                                                   |

Example `parse/refused.jsonl#seq-0`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 0,
    "id": "e3",
    "at": "2026-11-24T10:00:02.000Z",
    "causationId": "e1",
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "checkpoint",
    "data": { "message": "x" }
  },
  "answer": { "refused": { "code": "shape" } }
}
```

## event.number

<a id="event.number.double"></a>
**event.number.double** · MUST · rows — A number where the format takes any value (a payload, a tool's arguments, a module's data) is an IEEE 754 double.

<a id="event.number.round-trip"></a>
**event.number.round-trip** · MUST · rows — A reader reads a number where the format takes any value as the nearest double and a writer writes that double as `JSON.stringify` does, the same bytes `JCS` hashes.

<a id="event.number.exact"></a>
**event.number.exact** · MUST · rows — `9007199254740993` where the format takes any value is written back `9007199254740992`, and an implementation that keeps such a number exact (a decimal or a big integer) writes a log the others do not (scenario `payload-numbers-are-doubles`).

<a id="event.number.string"></a>
**event.number.string** · MUST · unobservable — A value that must survive beyond a double's precision travels as a string.

## event.optional

<a id="event.optional.absent"></a>
**event.optional.absent** · MUST · rows — An optional key the format names is absent or holds a value of its type, never `null`; only a slot, a value typed `unknown` such as a signal's `payload`, may hold `null`.

Example `parse/refused.jsonl#causationid-null-on-a-decision`:

```json
{
  "given": {
    "v": 1,
    "runId": "run-1",
    "seq": 3,
    "id": "e3",
    "at": "2026-11-24T10:00:02.000Z",
    "causationId": null,
    "actor": { "executorId": "executor-a", "lease": 2 },
    "kind": "checkpoint",
    "data": { "message": "x" }
  },
  "answer": { "refused": { "code": "shape" } }
}
```
