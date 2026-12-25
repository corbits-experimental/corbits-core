import type {
  Cause,
  Command,
  Failure,
  GateAnswer,
  InferenceSourceRef,
  ResultContent,
  RunState,
  Turn,
} from "@corbits-experimental/core-protocol";
import type { Draft } from "../decision/draft.ts";

// What every function of an agent's spec is given: the run's state, the
// cause being decided on, the run's id and the spec's `config`.
export interface AgentContext<C = unknown> {
  readonly state: RunState;
  readonly cause: Cause;
  readonly runId: string;
  readonly config: C;
}

// What a person or a hook shows the model: text, or text and media blocks.
export type Shown = string | Extract<ResultContent, readonly unknown[]>;

// What a seam decides: `after` when a reply that asks for no tool has
// joined the conversation, `before` before a new model request. Applied in
// this order: `record` appends module events and `show` a user turn; `call` (a
// module op's `issue(...)`) or `ask` (a gate's request) holds the reply or
// the request until its outcome or answer, on which the seam is asked
// again; `fail` ends the run. Undefined, or `record` alone, lets the reply
// stand or the request go; a reply `show` follows asks the model again.
export interface SeamDecision {
  readonly record?: readonly Command[];
  readonly show?: Shown;
  readonly call?: Command;
  readonly ask?: unknown;
  readonly fail?: Failure;
}

// `compact`, read only when nothing holds the request, compacts the
// conversation with the agent's compactor before the request goes out; its
// reason is recorded on `turn.compacted` and named in a summary's intent
// id, so it is one name segment.
export type Before = SeamDecision & { readonly compact?: string };

// What `after` decides: a seam decision with nothing of its own.
export type After = SeamDecision;

// How a conversation is compacted: by the model with `prompt` (default
// the agent's own summary prompt) on `source` (default the agent's), or by
// `summarize`, a pure function of the turns it replaces, answering text (one
// user turn) or the turns that stand for them, which may be none. `keep`
// turns at the end stay out of the summary. `name` is recorded on
// `turn.compacted`.
export type Compactor =
  | {
      readonly name: string;
      readonly keep?: number;
      readonly prompt?: string;
      readonly source?: InferenceSourceRef;
    }
  | {
      readonly name: string;
      readonly keep?: number;
      summarize(turns: readonly Turn[]): string | readonly Turn[];
    };

// A function of the context, as a property, that takes any spec's `config`
// type where `unknown` is expected (the method form is bivariant).
export type OfContext<C, R> = {
  bivariant(ctx: AgentContext<C>): R;
}["bivariant"];

// What `before` and `after` are given: with `answer` when asked again on
// the answer to their `ask`. For `after` the reply is the last assistant
// turn of the state, and the last turn but when a message joined during a
// hold.
export type SeamContext<C = unknown> = AgentContext<C> & {
  readonly answer?: GateAnswer;
};

export function contextOf(
  agent: { readonly config?: unknown },
  d: Draft,
): AgentContext {
  const { config } = agent;
  return { state: d.state, cause: d.cause, runId: d.runId, config };
}
