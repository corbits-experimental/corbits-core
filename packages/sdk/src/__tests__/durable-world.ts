// The world a random durable run lives in: what comes to it next, chosen
// from what its log is waiting for and what nobody asked for.

import type {
  Deployed,
  Fed,
  Run,
} from "../internal/conformance/subjects-durable.ts";
import type { Program } from "../internal/conformance/durable-program.ts";
import { edited } from "./durable-programs.ts";
import type { Dice } from "./random.ts";

const FAILURES = [
  { code: "down", message: "down" },
  { code: "down", message: "for good", retryable: false },
  { code: "busy", message: "busy", retryAfterMs: 5000 },
  { code: "interrupted", message: "interrupted", retryable: false },
  { code: "port-error", message: "port-error" },
  { code: "aborted", message: "aborted" },
  { message: "no code", retryAfterMs: 1500.5 },
];

// Trimmed at its ends of all that ECMAScript takes off, and nowhere else.
const BLOCKS = [
  { type: "text", text: "\u00A0 out of" },
  { type: "text", text: " paper \uFEFF\n" },
];

// A value that nests so deep.
const nested = (depth: number): object =>
  depth === 1 ? {} : { v: nested(depth - 1) };

// What a tool answers when its port did: mostly something of its own (`n`),
// so that two attempts can give what is alike and what is not.
function toolResult(dice: Dice, n: number): object {
  const own = { content: `n${String(n)}` };
  if (dice.may(0.6)) return own;
  return dice.pick<object>([
    { content: "same" },
    { content: "same" },
    { content: "done" },
    { content: "done" },
    { content: "broken", isError: true },
    { content: "no", isError: true, error: { code: "down", message: "no" } },
    { content: "ask", pending: { request: 1 } },
    { content: "no", error: { code: "down", message: "no" } },
    { content: BLOCKS, isError: true },
    { content: { b: 1, "10": [2], "9": null }, isError: true },
    { content: { "10": 1, b: BLOCKS } },
    { content: nested(31) },
    { content: nested(32) },
    { content: nested(59) },
    {
      content: "ask",
      pending: { request: 1 },
      isError: true,
      ...dice.maybe(0.5, () => ({ error: { code: "down", message: "no" } })),
    },
  ]);
}

const USAGE = {
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  thinking: 0,
};

function outputOf(dice: Dice, kind: string, intentId: string, n: number) {
  if (kind === "intent.tools.run") {
    return { result: { callId: intentId, ...toolResult(dice, n) } };
  }
  if (kind !== "intent.inference.complete") {
    return { chargeId: `ch-${String(n)}` };
  }
  const text = { type: "text", text: `t${String(n)}` };
  const refusal = { type: "refusal", reason: `no ${String(n)}` };
  const thought = { type: "thinking", thinking: "well" };
  const content = dice.pick([
    [text],
    [text],
    [text],
    [text],
    [thought, text, thought, text],
    [text, refusal],
  ]);
  const at = "2026-11-24T10:00:00.000Z";
  const turn = { role: "assistant", content, at };
  const served = dice.maybe(0.3, () => ({ served: { sourceId: "other" } }));
  return { turn, usage: USAGE, stopReason: "end", ...served };
}

const input = (kind: string, data: { inputId: string }): Fed => ({
  input: { kind, data },
});

// As deep as an undo may be given, one more, as deep as `durable:late` can
// hold, and one more.
const DEPTHS = [31, 32, 61, 62];

const CHILD_CODES = [
  "tired",
  "tired",
  "not-undone",
  "unserved-after-start",
  "schedule-to-start-exceeded",
];

function childEnd(dice: Dice): object {
  if (dice.may(0.65)) {
    const value = dice.may(0.7) ? 7 : nested(dice.pick(DEPTHS));
    const output = { ref: `json:${JSON.stringify(value)}` };
    return { status: "completed", ...dice.maybe(0.8, () => ({ output })) };
  }
  const code = dice.pick(CHILD_CODES);
  const error = { code, message: `was ${code}` };
  const status = dice.pick(["failed", "cancelled"]);
  return { status, ...dice.maybe(0.5, () => ({ error })) };
}

const answered = (id: string, gateId: string, answer: object): Fed =>
  input("input.answer", { inputId: `g${id}`, gateId, answer } as never);

// Everything the run may be told of what it asked for. A call whose step
// has settled is still among them: its answer is then a late one.
function awaited(dice: Dice, run: Run, n: number): Fed[] {
  const { inFlight, timers, gates, children, status } = run.state();
  const id = String(n);
  // The log takes no event of a module the run no longer declares.
  const isTaken = ({ kind }: { kind: string }): boolean =>
    !kind.startsWith("intent.payments:") ||
    status.modules?.some(({ name }) => name === "payments") === true;
  const answers = inFlight
    .filter((one) => isTaken(one))
    .map((intent): Fed => {
      const { intentId } = intent.data as { intentId: string };
      const result = dice.may(0.75)
        ? { ok: true, output: outputOf(dice, intent.kind, intentId, n) }
        : { ok: false, error: dice.pick(FAILURES) };
      return { outcome: { intentId, result } };
    });
  const fired = timers
    .filter((timer) => !timer.fired)
    .map(({ timerId }) => {
      const data = { inputId: `_timer-${timerId}`, timerId };
      return input("input.timer", data);
    });
  const decided = gates.map(({ gateId }) => {
    const decision = dice.may(0.8) ? "approved" : "denied";
    // One that decides nothing, though it says something.
    const said = dice.pick([{ content: "hm" }, { reason: "hm" }]);
    if (dice.may(0.1)) return answered(id, gateId, said);
    const answer = {
      ...(dice.may(0.9) ? { decision } : { decision, content: "yes" }),
      ...dice.maybe(0.3, () => ({ reason: "so" })),
    };
    return answered(id, gateId, answer);
  });
  const ended = Object.values(children)
    .filter((child) => child.status === undefined)
    .map(({ childRunId }) => {
      const data = { inputId: `_child-${id}`, childRunId, end: childEnd(dice) };
      return input("input.childEnded", data);
    });
  return [...answers, ...fired, ...decided, ...ended];
}

// What comes unasked, or before anything asks for it.
function stray(dice: Dice, n: number): Fed {
  const id = String(n);
  const signal = {
    inputId: `s${id}`,
    signalId: `s${id}`,
    signalName: dice.pick(["s", "t"]),
    payload: n,
    ...dice.maybe(0.3, () => ({ correlationId: "k" })),
  };
  const receipt = { inputId: `payments:${id}`, data: { chargeId: `r-${id}` } };
  const said = dice.may(0.8) ? { content: `hi ${id}` } : { payload: { n } };
  const message = { inputId: `m${id}`, message: said };
  // Mostly of a gate that is closed, or that never was.
  const gateId = `durable-changed-${String(1 + dice.int(3))}`;
  const denied = { inputId: `d${id}`, gateId, answer: { decision: "denied" } };
  return dice.pick([
    input("input.signal", signal),
    input("input.signal", signal),
    input("input.message", message),
    input("input.answer", denied),
    input("input.payments:receipt", receipt),
  ]);
}

const isInput = (fed: Fed): boolean => "input" in fed;

// How often a run is stopped, cancelled, deployed to and told a thing twice.
const CHANCES = {
  stop: 0.02,
  cancel: 0.005,
  deploy: 0.05,
  edit: 0.15,
  again: 0.05,
};

type Carried = Pick<Deployed, "modules" | "directors">;

// The modules and directors some code brings with it.
export const carried = (dice: Dice): Carried => ({
  modules: dice.may(0.8) ? ["payments"] : [],
  ...dice.maybe(0.5, () => ({
    directors: dice.pick([["kid", "undoer"], ["kid"], ["undoer"], []]),
  })),
});

export function next(
  dice: Dice,
  run: Run,
  feed: readonly Fed[],
  // The function the run began with, where a deployment may change it.
  base: { readonly program: Program; readonly isChanged: boolean },
): Fed {
  // Greater at every cause, whatever log the run was given.
  const n = run.log.length;
  if (dice.may(CHANCES.stop)) {
    const data = {
      ...dice.maybe(0.5, () => ({ reason: "enough" })),
      ...dice.maybe(0.2, () => ({ more: 1 })),
    };
    const stop = { inputId: `durable:${String(n)}`, data };
    return input("input.durable:stop", stop);
  }
  if (dice.may(CHANCES.cancel)) {
    const cancel = { inputId: "_cancel", reason: "enough", origin: "operator" };
    return input("input.cancel", cancel);
  }
  if (dice.may(base.isChanged ? CHANCES.edit : CHANCES.deploy)) {
    const isNew = base.isChanged && dice.may(0.6);
    const program = isNew ? edited(dice, base.program) : base.program;
    const hash = `h${String(1 + dice.int(4))}`;
    const parts = base.isChanged && dice.may(0.4) ? carried(dice) : {};
    return { deploy: { hash, program, ...parts } };
  }
  const told = feed.filter((fed) => isInput(fed));
  if (told.length > 0 && dice.may(CHANCES.again)) return dice.pick(told);
  const all = awaited(dice, run, n);
  return all.length === 0 || dice.may(0.2) ? stray(dice, n) : dice.pick(all);
}
