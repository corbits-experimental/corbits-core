import { jsonRef } from "@corbits-experimental/core-protocol";
import { addressOf, spawned } from "../decision/children.ts";
import type { Book } from "./book.ts";
import { awaitInput, early } from "./early.ts";
import { type Asked } from "./format.ts";
import { callId } from "./records.ts";

// An attempt of a step set to work: its time limit, then what it asks for.
// False where its answer is there already.
export function perform(
  book: Book,
  step: string,
  asked: Asked,
  attempt: number,
): boolean {
  const { timeoutMs } = asked;
  const expiresAt =
    timeoutMs === undefined
      ? undefined
      : book.setTimer(`timeout-${step}-${String(attempt)}`, timeoutMs);
  return send(book, step, asked, attempt) || wait(book, step, asked, expiresAt);
}

function issue(
  book: Book,
  intentId: string,
  [port, op]: [string, string],
  input: object,
): void {
  const command = { type: "issue", port, op, input, intentId } as never;
  book.issue(command, `intent.${port}.${op}`, { intentId, input });
}

// The steps that have an effect outside the run. False for any other.
function send(
  book: Book,
  step: string,
  asked: Asked,
  attempt: number,
): boolean {
  const intentId = callId(step, attempt);
  if ("call" in asked) {
    const { tool: name, with: args } = asked.call;
    const call = { id: intentId, name, arguments: args };
    issue(book, intentId, ["tools", "run"], { call, grants: [] });
  } else if ("op" in asked) {
    const { module, op, with: data } = asked.op;
    const kind = `intent.${module}:${op}`;
    // One key for every attempt, so the module's port can tell a repeat.
    const key = `${book.runId}/call-${step}`;
    const input = { intentId, input: data, key };
    book.issue({ type: "module", kind, data, key, intentId }, kind, input);
  } else if ("child" in asked) {
    const { director, hash, with: input } = asked.child;
    const child = book.childId(step, attempt);
    const address = addressOf(director, hash);
    const data = spawned(step, child, address, jsonRef(input));
    book.append("child.spawned", data);
  } else if ("prompt" in asked) {
    const { source, instructions: systemPrompt, about } = asked.prompt;
    const content = [{ type: "text", text: about }];
    const turns = [{ role: "user", content, at: book.now }];
    const input = { source, tools: [], turns, options: { systemPrompt } };
    issue(book, intentId, ["inference", "complete"], input);
  } else return false;
  return true;
}

// The steps that wait for something to come to the run.
function wait(
  book: Book,
  step: string,
  asked: Asked,
  expiresAt: string | undefined,
): boolean {
  if ("gate" in asked) {
    const expires = expiresAt === undefined ? {} : { expiresAt };
    const gate = { gateId: step, stepId: step, ...asked.gate, ...expires };
    book.append("gate.opened", gate);
  } else if ("sleep" in asked) {
    book.setTimer(`sleep-${step}`, asked.sleep.ms);
  } else if ("until" in asked) {
    const { at } = asked.until;
    book.append("timer.set", { timerId: `sleep-${step}`, at });
  } else if ("now" in asked || early(book, asked)) return false;
  else awaitInput(book, step, asked);
  return true;
}
