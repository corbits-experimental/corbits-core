import { inFile, type Fault } from "./durable-faults.ts";

// What engines written apart from one set of rules read differently until
// the rules said which it is. Each is put back here, so that a row tells it
// to the next engine too.

export const AGREED_FAULTS: readonly Fault[] = [
  ...inFile("refused", {
    "collision allowed": ["if (Object.hasOwn(sent, outputAs))", "if (false)"],
    "null collision allowed": [
      "if (Object.hasOwn(sent, outputAs))",
      "if ((sent as Record<string, unknown>)[outputAs] != null)",
    ],
    "no object allowed": ["if (!isObject(sent))", "if (false)"],
    "a call given no object": [
      '"call" in asked && !isObject(asked.call.with)',
      "false",
    ],
    "until no time": ["!isTime(asked.until.at)", "false"],
    "a day there is not": [
      "!isTime(asked.until.at)",
      "!parse(IsoTime, asked.until.at).ok",
    ],
    "no longest sleep": ["!isWhole(ms, 0, LONGEST) || ", ""],
    "no longest limit": [" || !isWhole(timeoutMs, 1, LONGEST)", ""],
    "the longest itself refused": [
      "const LONGEST = 3_153_600_000_000;",
      "const LONGEST = 3_153_599_999_999;",
    ],
    "any number of attempts": [
      "if (!isWhole(attempts, 1, MOST_ATTEMPTS)) {",
      "if (false) {",
    ],
    "999 attempts at most": [
      "const MOST_ATTEMPTS = 1000;",
      "const MOST_ATTEMPTS = 999;",
    ],
    "any backoff": ["!isWhole(backoffMs, 0, DAY) || ", ""],
    "any longest backoff": [" || !isWhole(maxBackoffMs, 0, DAY)", ""],
    "a day itself refused": [
      "const DAY = 86_400_000;",
      "const DAY = 86_399_999;",
    ],
    "any kind of input": ["!awaitsInput(kind) || ", ""],
    "a stop may be awaited": [' || kind === "input.durable:stop"', ""],
    "any depth": ["isDeeper(given(asked), DEEPEST)", "false"],
    "31 deep at most": ["const DEEPEST = 32;", "const DEEPEST = 31;"],
    "33 deep": ["const DEEPEST = 32;", "const DEEPEST = 33;"],
    "a list is not counted": [
      "isDeeper(one, most - 1)",
      "isDeeper(one, Array.isArray(value) ? most : most - 1)",
    ],
    "a gate shows anything": [
      'return "gate" in asked ? asked.gate.request : withOf(asked);',
      "return withOf(asked);",
    ],
  }),
  ...inFile("steps", {
    "a wait cut to whole milliseconds": ["Math.ceil(", "Math.floor("],
  }),
  ...inFile("replay", {
    "what it let go before its end": [
      'if (ended && !this.isLive) throw new Changed({ why: "ends" });\n      this.flush(ended && "error" in ended ? ended.error.code : undefined);',
      'this.flush(ended && "error" in ended ? ended.error.code : undefined);\n      if (ended && !this.isLive) throw new Changed({ why: "ends" });',
    ],
    "let go while parked is no fit": [
      "if (id === undefined || !book.isOpen(id)) continue;",
      "if (id === undefined || (this.isLive && !book.isOpen(id))) continue;",
    ],
    "at once before what settled": [
      "if (next === undefined) {",
      "if (next === undefined || (this.isLive && this.book.ready.length > 0)) {",
    ],
    "gone before let go": [
      "for (const step of steps) {",
      "for (const step of steps.toSorted((a, b) => Number(this.at.has(a)) - Number(this.at.has(b)))) {",
    ],
    "let go before gone": [
      "for (const step of steps) {",
      "for (const step of steps.toSorted((a, b) => Number(this.at.has(b)) - Number(this.at.has(a)))) {",
    ],
  }),
  ...inFile("engine", {
    "run only at news": [
      "  const replay = goOn(book, fn, stood, kept);",
      '  if (gateId === undefined && cause.type !== "started" && stoodOf(book).seen <= stood.seen) return book.commands;\n  const replay = goOn(book, fn, stood, kept);',
    ],
  }),
  ...inFile("stood", {
    "a step let go was seen": ['phase === "cancelled" || !isOwn', "!isOwn"],
  }),
  ...inFile("end", {
    "a denial under other code tries it": [
      'answer.decision !== "denied") {',
      'answer.decision !== "denied" || "content" in answer) {',
    ],
  }),
  ...inFile("format", {
    "a list is an object": [" && !Array.isArray(value)", ""],
  }),
  ...inFile("records", {
    "undos in the order of their steps": ["[1, -n]", "[1, n]"],
    "doubt forgotten once completed": [
      "if (doubts.has(id)) return true;",
      'if (doubts.has(id) && view.phase !== "completed") return true;',
    ],
  }),
  ...inFile("book", {
    "a call begun now is not in flight": [
      "this.state = applyDecision(this.state, event, this.now);\n  }\n\n  note(",
      "void event;\n  }\n\n  note(",
    ],
  }),
  ...inFile("hear", {
    "what comes after the end is lost": [
      'if (step === undefined) book.note("kept"',
      'if (step === undefined) book.isEnded || book.note("kept"',
    ],
    "an early answer left till the function fits": [
      "      settleReady(book);\n",
      "",
    ],
  }),
  ...inFile("thrown", {
    "no code is no code": [
      'return { code: "threw", ...thrown.failure };',
      "return thrown.failure;",
    ],
    "no code loses the rest": [
      'return { code: "threw", ...thrown.failure };',
      'return { code: thrown.code ?? "threw", message: thrown.message };',
    ],
  }),
  ...inFile("release", {
    "sleep cleared first": [
      "  book.clearTimer(`timeout-${step}-${nth}`);",
      "  book.clearTimer(`sleep-${step}`);\n  book.clearTimer(`timeout-${step}-${nth}`);",
    ],
    "gate cleared first": [
      "  book.clearTimer(`timeout-${step}-${nth}`);",
      '  if (book.state.gates.some((g) => g.gateId === step)) book.append("gate.cleared", { gateId: step });\n  book.clearTimer(`timeout-${step}-${nth}`);',
    ],
  }),
  ...inFile("perform", {
    "a time put in another form": [
      "const { at } = asked.until;",
      "const at = new Date(asked.until.at).toISOString();",
    ],
  }),
  ...inFile("reading", {
    "only the last version looked at": [
      "if (moduleRefusal(reader, {}, state)) {",
      "if (state.status.modules!.some((m) => m.name === durable.name && m.version !== durable.version)) {",
    ],
  }),
  ...inFile("answers", {
    "an error only with isError": [
      "if (result.error !== undefined) return",
      "if (result.error !== undefined && result.isError) return",
    ],
    "pending first": [
      "if (result.error !== undefined) return",
      'if (result.pending !== undefined) return fail({ code: "pending", message: "" });\n  if (result.error !== undefined) return',
    ],
    "words with nothing between": [
      "const text = textOf(turn);",
      'const text = (content as unknown as { text?: string }[]).map((one) => one.text ?? "").join("");',
    ],
  }),
];
