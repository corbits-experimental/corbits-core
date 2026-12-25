import type { GateAnswer } from "@corbits-experimental/core-protocol";
import type { Draft } from "../decision/draft.ts";
import { reasonRefused } from "./compact.ts";
import { contextOf, type SeamContext, type SeamDecision } from "./context.ts";
import { shownTurn } from "./conversation.ts";
import type { Agent } from "./spec.ts";

// The ids of what a seam holds on: its call's intent and its question's
// gate, by the head they were minted at. `before` holds a request, `after`
// a reply.
const BEFORE = "before-";
const AFTER = "after-";

// Whether an intent or gate id is one `before` held a request on.
export function isBefore(id: string): boolean {
  return id.startsWith(BEFORE);
}

// Whether an intent or gate id is one `after` held a reply on.
export function isAfter(id: string): boolean {
  return id.startsWith(AFTER);
}

// Applies what a seam returned, in its one order: `record`, then `show`,
// then one of `call`, `ask` and `fail`, which hold under `holdId`. True
// when it holds (or failed the run).
function applySeam(d: Draft, decided: SeamDecision, holdId: string): boolean {
  const { record = [], show, call, ask, fail } = decided;
  for (const command of record) d.module(command);
  const turn = show === undefined ? undefined : shownTurn(show, d.at);
  if (turn) d.turn(turn);
  if (call) d.module({ ...call, intentId: holdId } as typeof call);
  else if (ask !== undefined) d.gate(holdId, "answer", {}, ask);
  else if (fail) d.fail(fail);
  return call !== undefined || ask !== undefined || fail !== undefined;
}

// What asking `before` came to: the request is held (or the run failed), or
// it goes out, after the compaction `before` asked for when it asked.
export type Asked =
  { readonly held: true } | { readonly held: false; readonly compact?: string };

const HELD: Asked = { held: true };
const GOES: Asked = { held: false };

function seamContext(
  agent: Agent,
  d: Draft,
  answer: GateAnswer | undefined,
): SeamContext {
  const ctx = contextOf(agent, d);
  return answer ? { ...ctx, answer } : ctx;
}

// Asks `before` about the request about to be made. A reason to compact is
// read only when nothing holds the request, since a held request is decided
// afresh on its outcome or answer.
export function askBefore(agent: Agent, d: Draft, answer?: GateAnswer): Asked {
  const decided = agent.before?.(seamContext(agent, d, answer));
  if (!decided) return GOES;
  if (applySeam(d, decided, `${BEFORE}${String(d.head)}`)) return HELD;
  const { compact } = decided;
  if (compact === undefined) return GOES;
  const refused = reasonRefused(compact);
  if (refused === undefined) return { held: false, compact };
  d.fail({
    message: `agent ${agent.id}: before asked to compact for ${JSON.stringify(compact)}: ${refused}`,
    code: "invalid-compact-reason",
  });
  return HELD;
}

// Asks `after` about the reply that ended a cycle: true while it holds the
// reply (or failed the run).
export function askAfter(agent: Agent, d: Draft, answer?: GateAnswer): boolean {
  const decided = agent.after?.(seamContext(agent, d, answer));
  if (!decided) return false;
  return applySeam(d, decided, `${AFTER}${String(d.head)}`);
}
