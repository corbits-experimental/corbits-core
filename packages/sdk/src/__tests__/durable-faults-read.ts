// The faults of durable-faults.ts in what a run's log is read as, and in what
// of a step has to stay under new code.

import { inFile, type Fault } from "./durable-faults.ts";

export const READ_FAULTS: readonly Fault[] = [
  ...inFile("format", {
    "port-error certain": [', "port-error"]', "]"],
    "aborted certain": ['"interrupted", "aborted"', '"interrupted"'],
    "units not code points": ["[...name].map", 'name.split("").map'],
    "one gate for every park": [
      "`${CHANGED}-${String(park)}`",
      "`${CHANGED}-${String(Math.min(park, 1))}`",
    ],
    "two kinds are the first": [
      "another === undefined ? kind : undefined",
      "kind",
    ],
    "a prompt is never in doubt": [
      '"call", "op", "prompt", "child"]',
      '"call", "op", "child"]',
    ],
    "a child is never in doubt": [
      '"call", "op", "prompt", "child"]',
      '"call", "op", "prompt"]',
    ],
    "timeout certain": ['["timeout", "interrupted"', '["interrupted"'],
  }),
  ...inFile("records", {
    "undo owed for a plain failure": [
      'if (view.phase === "failed" || !hasEffect(record)) return false;',
      'if (view.phase === "failed") return true;\n  if (!hasEffect(record)) return false;',
    ],
    "doubted forgotten": ["if (doubts.has(id)) return true;", ""],
    "cancelled owes nothing": [
      'return view.phase === "cancelled" || state',
      'return view.phase !== "cancelled" && state',
    ],
    "completed run owes all": [
      'return state.status.status !== "completed" || undone !== "completed";',
      "return true;",
    ],
    "only the last attempt unanswered": [
      "for (let nth = 1; nth <= attempts",
      "for (let nth = Math.max(attempts, 1); nth <= attempts",
    ],
    "undo of a child not waited for": ["if (parents.has(id)) return true;", ""],
    "a wait let go is owed an undo": [
      'view.phase === "failed" || !hasEffect(record)',
      'view.phase === "failed"',
    ],
  }),
  ...inFile("group", {
    "every place filled at once": ["live.size < this.most &&", ""],
    "filled one at a time": [
      "while (live.size < this.most",
      "if (live.size < this.most",
    ],
    "the last begun runs first": [
      "toSorted((a, b) => a - b)",
      "toSorted((a, b) => b - a)",
    ],
    "a place freed is filled at the next wait": [
      "if (ended === before) yield;",
      "yield;",
    ],
  }),
  ...inFile("release", {
    "child not asked to stop": [
      'book.append("child.cancelRequested", { childRunId, ...how });',
      "",
    ],
    "gate left open when let go": [
      'book.append("gate.cleared", { gateId: step });',
      "",
    ],
    "let go names none": ["by === undefined ? {} : { by }", "{}"],
    "a child stopped is told no reason": [
      "data: { reason: stopping }",
      "data: {}",
    ],
    "a child is cancelled whatever ended the function": [
      "stopping === undefined ? {} : { input }",
      "{}",
    ],
    "a child is asked to stop twice": [" || cancelRequested", ""],
  }),
  ...inFile("answers", {
    "isError without error": ['code: "tool-error", message', "message"],
    "a refusal is an answer": [
      "content.some(({ type }) => DECLINED.has(type))",
      "false",
    ],
    "a safety block is an answer": [
      '["refusal", "safety_rating"]',
      '["refusal"]',
    ],
    "a refusal says nothing": [
      'code: "refused", message: text',
      'code: "refused", message: ""',
    ],
  }),
  ...inFile("reading", {
    "module version not looked at": [
      "moduleRefusal(reader, {}, state)",
      "false",
    ],
    "an erased stop takes the end that follows it along": [
      "e.kind !== durable.inputs.stop.kind",
      "true",
    ],
    "an absent event read as if it were there": [
      "absentValues(own).length > 0",
      "false",
    ],
    "steps that cannot be read by their ids": [
      "return [...new Set(started)].filter((id) => !recordOf(state.steps[id] ?? {}));",
      "return [...new Set(started)].filter((id) => !recordOf(state.steps[id] ?? {})).toSorted();",
    ],
    "an undone step owes nothing": [
      '?.phase !== "completed" || again.has(id)',
      '?.phase !== "completed"',
    ],
    "a failure after the undo is an output": [
      'ofOutcome(kind, data["result"]!).ok',
      "true",
    ],
    "a child after the undo not heard": [
      'if (ofChild(data["end"]!).ok) heard(data["childRunId"]!);',
      "",
    ],
    "a parked run is running": [
      'problem\n          ? "parked"',
      'problem\n          ? "running"',
    ],
  }),
];
