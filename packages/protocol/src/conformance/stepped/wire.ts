import { TesteeDied } from "./died.ts";
import type { Json, Outcome } from "./row.ts";

// The stdio testee contract for conversations: JSON Lines, one request a line
// on the testee's stdin, one reply a line on its stdout, each reply carrying
// its request's `id`. .ai/docs/spec/CONVERSATIONS.md, written by
// scripts/spec-conversations.ts, states every op, what `hello`'s `offers`
// mean and the fixture a driven port's `open` answers.

export interface WireRequest {
  readonly id: number;
  readonly op: string;
  readonly [key: string]: Json | undefined;
}

export type WireReply =
  | { readonly id: number; readonly ok: Json }
  | { readonly id: number; readonly error: string }
  | { readonly id: number; readonly reading: true }
  | { readonly id: number; readonly answer: Json }
  | {
      readonly id: number;
      readonly refused: { readonly code: string; readonly or?: string[] };
    }
  | { readonly id: number; readonly unsupported: string }
  // Never on the wire: what the runner puts for a reply that cannot come.
  | { readonly id: number; readonly died: string };

// A call's outcome on the wire, and back.
export function outcomeReply(id: number, outcome: Outcome): WireReply {
  if ("answer" in outcome) return { id, answer: outcome.answer };
  if ("unsupported" in outcome) return { id, unsupported: outcome.unsupported };
  const [code = "", ...or] = outcome.refused;
  return { id, refused: or.length > 0 ? { code, or } : { code } };
}

export function replyOutcome(reply: WireReply): Outcome {
  if ("died" in reply) throw new TesteeDied(reply.died);
  if ("answer" in reply) return { answer: reply.answer };
  if ("unsupported" in reply) return { unsupported: reply.unsupported };
  if ("refused" in reply) {
    return { refused: [reply.refused.code, ...(reply.refused.or ?? [])] };
  }
  if ("error" in reply)
    return { unsupported: `the testee broke: ${reply.error}` };
  return { unsupported: "the testee answered a call with no outcome" };
}
