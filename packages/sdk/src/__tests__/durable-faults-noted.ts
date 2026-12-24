// The faults of durable-faults.ts in what an engine makes of events and keys it
// cannot read, of what was erased, and of what is too deep to record.

import { inFile, type Fault } from "./durable-faults.ts";

export const NOTED_FAULTS: readonly Fault[] = [
  ...inFile("format", {
    "repeat from 1": [
      'this.numbers.get(name) ?? 1;\n    let id = "";\n    do {\n      id = stepName(k === 1 ? name : `${name}-${String(k)}`);\n      k += 1;',
      'this.numbers.get(name) ?? 0;\n    let id = "";\n    do {\n      id = stepName(k === 0 ? name : `${name}-${String(k)}`);\n      k += 1;',
    ],
    "the number after the hash": [
      "id = stepName(k === 1 ? name : `${name}-${String(k)}`);",
      "id = k === 1 ? stepName(name) : `${stepName(name)}-${String(k)}`;",
    ],
  }),
  ...inFile("noted", {
    "a doubt of no step is read": [
      "doubted.every((one) => isDoubt(one)) &&",
      "",
    ],
    "a park with no problem is read": [
      "parked.every((one) => problemOf(one) !== undefined) &&",
      "",
    ],
    "an end with no error is read": [
      "ended.every((one) => errorOf(one) !== undefined)",
      "true",
    ],
    "an end not read is no end": [
      "held.ended.map((one) => ({ error: errorOf(one) ?? UNREAD }))",
      "held.ended.filter((one) => errorOf(one) !== undefined)",
    ],
    "a park not read is no park": [
      "parked: held.parked.map((one) =>\n      parse(Parked, copied(one)).ok ? one : ({ seen: 0 } as typeof one),\n    )",
      "parked: held.parked.filter((one) => parse(Parked, copied(one)).ok)",
    ],
    "a park not read has seen what it says": [
      "parse(Parked, copied(one)).ok ? one : ({ seen: 0 } as typeof one)",
      "one",
    ],
    "an input kept with no id is taken": [
      "held.kept.filter((one) => parse(Taken, one).ok)",
      "held.kept",
    ],
    "an error with a key not named is none": ['.onUndeclaredKey("delete")', ""],
    "an error's key not named is handed on": [
      '.onUndeclaredKey("delete")',
      '.onUndeclaredKey("ignore")',
    ],
    "a problem's key not named is handed on": ['"+": "delete", ', ""],
    "a park of nothing is taken apart": [
      "const read = parse(Shown, copied(one));",
      "const read = parse(Shown, { problem: (one as { problem: unknown }).problem });",
    ],
    "a park is written in as it is read": ["structuredClone(one)", "one"],
    "a problem's step may be anything": [
      'why: "string", "step?": "string"',
      'why: "string"',
    ],
    "an error with no message is one": [
      'type({ error: Failure.onUndeclaredKey("delete") })',
      'type({ error: "object" })',
    ],
  }),
  ...inFile("changed", {
    "a key not known is compared, of a call": [
      "return { call: tool, input };",
      "return asked.call;",
    ],
    "a key not known is compared, of an op": [
      "return { module, op, input };",
      "return asked.op;",
    ],
    "a key not known is compared, of a signal": [
      "return { signal: name, of };",
      "return asked.signal;",
    ],
    "a key not known is compared, of an input": [
      "return { kind: asked.input.kind };",
      "return asked.input;",
    ],
    "any undo is the one that lacks": [
      "held !== undefined && held.outputAs === now.outputAs && isSame(held, now)",
      "true",
    ],
  }),
  ...inFile("book", {
    "a step held by its undo alone": [
      "if (!isSame(held, asked)) return false;",
      "",
    ],
    "every undo is held against the log's": [
      "      this.lacks(undo) === undefined ||\n",
      "",
    ],
  }),
  ...inFile("records", {
    "an output erased is handed on": [
      " || (isOwn(view.stepId) && isErased(view))",
      "",
    ],
  }),
  ...inFile("undo", {
    "an output erased is an empty text": [
      "if (isErased(view)) return undefined;",
      "",
    ],
  }),
  ...inFile("hear", {
    "an input of any depth is kept": [
      "isDeeper(data, DEEPEST_NOTED) ? {} : { data }",
      "{ data }",
    ],
  }),
];
