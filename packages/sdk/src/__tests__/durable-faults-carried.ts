// The faults of durable-faults.ts in what a run is told of code that lacks
// something, of records nobody can read, and of words that are an engine's
// own.

import { inFile, type Fault } from "./durable-faults.ts";

export const CARRIED_FAULTS: readonly Fault[] = [
  ...inFile("carried", {
    "what the run declares not looked at": [
      "return declared !== undefined && declared.version === carried?.version;",
      "return carried !== undefined;",
    ],
    "an input not declared is waited for": [
      'if ("input" in asked) {',
      "if (false) {",
    ],
    "a module declared has every op": [
      "if (!moduleOp(director, kind)) return",
      "if (false) return",
    ],
    "any arguments of an op": ["return message === undefined", "return true"],
    "arguments that lack the output are refused": [
      "if (asked.outputAs !== undefined) return undefined;",
      "",
    ],
    "a child of any director": [
      "!directors || directors.some(({ ref }) => ref === director)",
      "true",
    ],
    "no list is an empty one": [
      "!directors || directors.some",
      "directors?.some",
    ],
    "an undo is not looked at": [
      "undo && lackOfOne(state, parts, undo)",
      "undefined",
    ],
    "arguments said before what is missing": [
      'own?.code === "invalid-arguments" && undos ? undos : (own ?? undos)',
      "own ?? undos",
    ],
  }),
  ...inFile("steps", {
    "an attempt due again is not looked at": ["if (lack) {", "if (false) {"],
    "an attempt due again says invalid-arguments": [
      'fail({ ...lack, code: "not-carried" })',
      "fail(lack!)",
    ],
    "a child cut off is in no doubt": [
      "gave.isCutOff || isDoubtful",
      "isDoubtful",
    ],
  }),
  ...inFile("answers", {
    "a child not undone is in no doubt": [
      ' || error?.code === "not-undone"',
      "",
    ],
    "a child cancelled is in no doubt": ['status === "cancelled" || ', ""],
    "a child that failed is in doubt": [
      'status === "cancelled"',
      'status !== "completed"',
    ],
    "an object is read as a turn": [
      "isObject(content) ? jcs(content) : textOf(content)",
      "textOf(content)",
    ],
    "blocks read as no text": [
      "message: said(result.content)",
      "message: String(result.content)",
    ],
  }),
  ...inFile("replay", {
    "a refusal is not looked for": ["if (lack && ", "if (false && "],
    "what is carried is judged for every step": [
      "if (lack && !this.isHeld(name, whole as Asked)) throw",
      "if (lack) throw",
    ],
    "a step refused is looked for by its bare name": [
      "return this.book.holds(names.next(name), asked);",
      "return this.book.holds(name, asked);",
    ],
    "what was let go before a wait takes an id": [
      "if (!op.dropped) names.next(op.name);",
      "names.next(op.name);",
    ],
    "every refusal is the function's own error": [
      "throw new StepFailed(lack)",
      "throw new TypeError(lack.message)",
    ],
    "a child is told the function's words": [
      '"error" in ended ? ended.error.code',
      '"error" in ended ? ended.error.message',
    ],
    "a node's code ends the function": [
      "error: endedBy(failureOf(thrown))",
      "error: failureOf(thrown)",
    ],
  }),
  ...inFile("end", {
    "any answer but an approval denies": [
      'answer.decision !== "denied"',
      'answer.decision === "approved"',
    ],
    "a stop's reason kept from the child": [
      'return { error: { code: "stopped", message }, reason, taken: given };',
      'return { error: { code: "stopped", message }, taken: given };',
    ],
    "a denial's reason kept from the child": [
      "return { error: { code: CHANGED, message }, reason, taken };",
      "return { error: { code: CHANGED, message }, taken };",
    ],
    "an undo that failed at once is waited for": [
      "if (!book.state.steps[undo] || book.isOpen(undo)) return;",
      'if (!book.state.steps[undo] || book.isOpen(undo) || book.commands.some((c) => c.type === "append" && c.event.kind === "step.started")) return;',
    ],
  }),
  ...inFile("stood", {
    "any answer at the gate tries": [
      'cause.event.data.answer.decision === "approved"',
      "true",
    ],
  }),
  ...inFile("engine", {
    "the gate shows no version": [
      "wentOnHash: was ?? directorHash",
      "wentOnHash: directorHash",
    ],
  }),
  ...inFile("format", {
    "an undo of any kind": ["UNDOES.has(kindOf(undo)) &&", ""],
    "an undo may have an undo": ['!Object.hasOwn(undo, "undo") &&', ""],
    "an undo may have a place": [
      '!Object.hasOwn(undo, "undo") &&\n  !Object.hasOwn(undo, "n")',
      '!Object.hasOwn(undo, "undo")',
    ],
  }),
  ...inFile("records", {
    "a function that completed is owed no undo": [
      ' || undone !== "completed";',
      ";",
    ],
    "a step with no place is read": [
      "if (isOwn(stepId) && record?.n === undefined) return null;",
      "",
    ],
    "an undo needs a place": [
      "if (isOwn(stepId) && record?.n === undefined) return null;",
      "if (record?.n === undefined) return null;",
    ],
    "any number is a place": [
      "n !== undefined && !isWhole(n, 1, Number.MAX_SAFE_INTEGER)",
      "n !== undefined && !(Number(n) >= 1)",
    ],
    "none is a place": ["!isWhole(n, 1, ", "!isWhole(n, 0, "],
    "a kind may hold a list": ["!isObject(value) || ", ""],
    "a kind may hold anything": ["|| !parse(VALUES[kind], value).ok", ""],
    "what is refused where asked is read": [
      "if (isRefused(record as Asked)) return false;",
      "",
    ],
    "any codes are read": ["&& parse(Codes, retry).ok", ""],
    "idempotent may be false": ["idempotent === true", "true"],
    "any undo is read": ["undo === undefined || isReadableUndo(undo)", "true"],
    "an output under no name": [" && !isRefused(undo, true)", ""],
    "an undo of a step not read comes first": ["[2, 0]", "[1, -Infinity]"],
    "what cannot be read is let go by its place": [
      "return [3, 0];",
      "return [0, 0];",
    ],
  }),
  ...inFile("hear", {
    "an output of any depth is recorded": [
      "const isHeld = !isDeeper(gave.value, DEEPEST_NOTED);",
      "const isHeld = true;",
    ],
    "an output as deep as can be is lost": ["MAX_DEPTH - 3", "MAX_DEPTH - 4"],
    "a step not read is tried again": [
      "if (recordOf(book.state.steps[id]!) === null) return;",
      "",
    ],
    "a child of a step not read is not heard": [
      "(id, nth) => book.childId(id, nth) === childRunId",
      '(id, nth) => "child" in book.record(id) && book.childId(id, nth) === childRunId',
    ],
  }),
  ...inFile("undo", {
    "an output not recorded hides nothing": [
      "d.late.filter((l) => l.step === id)",
      'd.late.filter((l) => l.step === id && "output" in l)',
    ],
  }),
  ...inFile("reading", {}),
  ...inFile("refused", {
    "a signal named as a message": ['name === "input.message" || ', ""],
    "a signal named as a module's input": [" || awaitsInput(name)", ""],
    "an undo of another kind is begun": [
      "if (!isUndoKind(undo)) {",
      "if (false) {",
    ],
    "an output given under any name": [
      'typeof outputAs !== "string" || outputAs === ""',
      "false",
    ],
    "an output given under an empty name": [' || outputAs === ""', ""],
    "a limit of no time": [
      "!isWhole(timeoutMs, 1, LONGEST)",
      "!isWhole(timeoutMs, 0, LONGEST)",
    ],
    "a part of a millisecond": ["Number.isSafeInteger(n) && ", ""],
    "less than no time": [
      "!isWhole(ms, 0, LONGEST)",
      "!isWhole(ms, -99, LONGEST)",
    ],
    "any depth for a model": [
      'if ("prompt" in asked) return asked.prompt.about;',
      'if ("prompt" in asked) return undefined;',
    ],
  }),
  ...inFile("step", {
    "an undo loses its own undo": [
      'if (another !== undefined) throw new TypeError("an undo has no undo");',
      "",
    ],
  }),
];
