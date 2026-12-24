// Faults put into the durable engine on purpose, each a change of one place
// in one of its files (src/internal/durable/), which some row has to show.
// None may make a decision go on for ever: they run in the test's process.
// A fault whose place is no longer in the file fails its test: write it
// anew against the code that took its place.

export interface Fault {
  readonly file: string;
  readonly name: string;
  readonly from: string;
  readonly to: string;
}

export const inFile = (
  file: string,
  faults: Readonly<Record<string, readonly [from: string, to: string]>>,
): Fault[] =>
  Object.entries(faults).map(([name, [from, to]]) => ({
    file,
    name,
    from,
    to,
  }));

export const FAULTS: readonly Fault[] = [
  ...inFile("book", {
    "a child is given its trigger": [
      "if (parent !== undefined) return",
      "if (false) return",
    ],
    "message to the last waiter": [
      "return this.open().find((id) => {",
      "return this.open().findLast((id) => {",
    ],
  }),
  ...inFile("early", {
    "kept taken twice": ["&& !taken.has(k.inputId)", ""],
    "early signal ignores its correlation": [
      "s.signalName === name && s.correlationId === of",
      "s.signalName === name",
    ],
    "a message is awaited by nobody": [
      'if ("message" in asked) return "input.message";\n',
      'if ("message" in asked) return undefined;\n',
    ],
  }),
  ...inFile("steps", {
    "backoff doubles at once": [
      "2 ** (nextAttempt - 2)",
      "2 ** (nextAttempt - 1)",
    ],
    "retryAfterMs ignored": ["error.retryAfterMs ?? 0", "0"],
    "attempts off by one": [
      "attempt >= retry.attempts",
      "attempt > retry.attempts",
    ],
    "unless ignored": ["if (retry.unless?.includes(code)) return false;", ""],
    "only ignored": [
      "if (retry.only && !retry.only.includes(code)) return false;",
      "",
    ],
    "retryable false ignored": [
      "return error.retryable !== false;",
      "return true;",
    ],
    "doubted every time": [
      " && !book.d.doubted.some((d) => d.step === step)",
      "",
    ],
    "doubted never": ['book.note("doubted", { step });', ""],
    "signal's wait written though let go": [
      'if (found === undefined || "signal" in asked) awaitInput(book, step, asked);',
      "awaitInput(book, step, asked);",
    ],
    "in doubt always again": ["return idempotent === true;", "return true;"],
    "in doubt hears retryable first": [
      "if (isInDoubt) return idempotent === true;",
      "if (error.retryable === false) return false;\n  if (isInDoubt) return idempotent === true;",
    ],
    "a wait may be in doubt": ["hasEffect(asked) && (", "("],
    "maxBackoffMs ignored": [
      "Math.min(backoffMs * 2 ** (nextAttempt - 2), maxBackoffMs)",
      "Math.min(backoffMs * 2 ** (nextAttempt - 2), DAY)",
    ],
    "maxBackoffMs caps what a failure asks": [
      "Math.max(backoff, Math.ceil(error.retryAfterMs ?? 0))",
      "Math.min(Math.max(backoff, error.retryAfterMs ?? 0), maxBackoffMs)",
    ],
  }),
  ...inFile("perform", {
    "op key by attempt": ["/call-${step}`", "/call-${intentId}`"],
  }),
  ...inFile("hear", {
    "tried again, takes nothing that came": ["settleReady(book);", ""],
    "late answer of an old attempt taken": [
      "callId(id, nth) === intentId",
      "intentId.startsWith(`${id}-`)",
    ],
    "input answer names no input": [
      "settle(book, gateId, give(answer), inputId)",
      "settle(book, gateId, give(answer))",
    ],
    "served source ignored": ["source: served ?? source", "source"],
    "late failure kept": [
      "if (step === undefined || !gave.ok) return;",
      "if (step === undefined) return;",
    ],
    "late not kept": ['book.note("late", {', "void ({"],
  }),
  ...inFile("replay", {
    "handed in order begun": [
      "\n      .toSorted((a, b) => b.settledSeq! - a.settledSeq!)",
      "\n      .toReversed()",
    ],
    "let-go order by drop": ["\n      .toSorted((a, b) => a.at - b.at)", ""],
    "let go of an open step unnoticed": [
      'if (!this.isLive) throw new Changed({ why: "lets-go", step: id });',
      "if (!this.isLive) continue;",
    ],
    "begins unnoticed": [
      'throw new Changed({ why: "begins", step: id });',
      "continue;",
    ],
    "asks unnoticed": [
      'throw new Changed({ why: "asks", step: id });',
      "continue;",
    ],
    "gone unnoticed at the end": [
      'if (op === undefined) throw new Changed({ why: "gone", step });',
      "if (op === undefined) continue;",
    ],
    "waits unnoticed": [
      'if (isLetGo && !op.dropped) throw new Changed({ why: "waits", step });',
      "",
    ],
    "ends unnoticed": [
      'if (ended && !this.isLive) throw new Changed({ why: "ends" });',
      "",
    ],
    "n skips": ["book.steps.length + 1", "op.at + 1"],
    "dropped before a wait recorded": [
      `if (op.dropped) continue;
      const id = this.name(op);`,
      "const id = this.name(op);",
    ],
    "clean-up may begin": ["if (this.isClosing) throw new LetGo();", ""],
    "gone unnoticed when handed over": [
      'if (op === undefined) throw new Changed({ why: "gone", step: next });',
      "if (op === undefined) continue;",
    ],
    "an undo of a step still waited for": [
      "if (!op.dropped && !op.answer) {",
      "if (false) {",
    ],
    "an undo of a step that has none": [
      "if (undoOf(this.book.record(step)) === undefined) {",
      "if (false) {",
    ],
    "a child let go as the function fails is cancelled": [
      "letGo(book, id, this.by, stopping);",
      "letGo(book, id, this.by);",
    ],
    "kept for ever: what it is run on from": [
      "    this.settled = [];\n    this.heard = 0;",
      "    this.settled = [];",
    ],
  }),
  ...inFile("changed", {
    "sleep and until differ": [
      'if ("sleep" in asked || "until" in asked) return "sleep";',
      'if ("sleep" in asked) return "sleep"; if ("until" in asked) return "until";',
    ],
    "child hash matters": [
      "return { child: director, input };",
      "return asked.child;",
    ],
    "instructions matter": [
      "return { prompt: asked.prompt.about };",
      "return asked.prompt;",
    ],
    "request matters": [
      "return { gate: asked.gate.type };",
      "return asked.gate;",
    ],
    "arguments ignored": [
      "return { call: tool, input };",
      "return { call: tool };",
    ],
    "the undo of any step will do": [
      "return { undo: undoneBy(asked) };",
      'return "undo";',
    ],
  }),
  ...inFile("engine", {
    "stop when over": [
      "book.isEnded ? undefined : stopOf(cause, gates)",
      "stopOf(cause, gates)",
    ],
    "stop leaves the gate": [
      '    for (const id of gates) book.append("gate.cleared", { gateId: id });\n    stop(',
      "    stop(",
    ],
    "the hash before not said": ["was === undefined ? {} : { was }", "{}"],
    "another director's gate is left": [
      'for (const id of left) book.append("gate.cleared", { gateId: id });',
      "",
    ],
    "a denial at another director's gate is not heard": [
      "stopOf(cause, gates)",
      "stopOf(cause, gateId === undefined ? [] : [gateId])",
    ],
  }),
  ...inFile("stood", {
    "other gate tries": ["cause.event.data.gateId === gateId &&", ""],
    "same hash tries at any cause": [
      "isApproval || d.parked.at(-1)?.directorHash !== directorHash",
      "true",
    ],
    "new hash waits for a person": [
      "isApproval || d.parked.at(-1)?.directorHash !== directorHash",
      "isApproval",
    ],
    "parked again sees what settled": [
      "if (parkedAt !== undefined) return d.parked.at(-1)?.seen ?? 0;",
      "",
    ],
    "a record that cannot be read is passed over": [
      "if (step !== undefined) throw",
      "if (false) throw",
    ],
    "unread, the last by id": [
      "const [step] = unknown(state)",
      "const step = unknown(state).at(-1)",
    ],
    "the hash before is this one": [
      "hash === state.status.directorHash ? undefined : hash",
      "hash",
    ],
    "parked again names the version that parked it": [
      "own?.parked?.wentOnHash",
      "own?.parked?.directorHash",
    ],
    "parked again names none": ["own?.parked?.wentOnHash", "undefined"],
    "a later park names the hash before": [
      "if (replaced?.seq === state.head) hash",
      "if (replaced !== undefined) hash",
    ],
    "another director's park names that director": [
      "hash = others[0].parked.wentOnHash",
      "hash = others[0].parked.directorHash",
    ],
    "only a document's gate is taken over": [
      "gateId !== parkedAt",
      'gateId.startsWith("workflow-changed-")',
    ],
    "a gate left from before parks": [
      "parkedGates(state)",
      "state.gates.filter((gate) => gate.parked !== undefined)",
    ],
    "an undo was seen": [" || !isOwn(stepId)", ""],
  }),
];
