import {
  createInferenceScripted,
  type ScriptedReply,
  type ScriptedTurn,
} from "@corbits-experimental/core-adapter-inference-scripted";
import type { OnDelta } from "@corbits-experimental/core-adapter-kit";
import type { PortInput } from "@corbits-experimental/core-protocol";
import { asFailure, Failed } from "../failed.ts";
import { callsOf, ModelCalls } from "../model-calls.ts";

export type Asked = PortInput<"inference", "complete">;
/** Text, data (given as JSON), a tool's `calls(..)`, or a `Failed` the model answers with. Nothing is read off a reply's keys. */
export type ModelReply = string | ModelCalls | Failed | object;
/** What the model is asked, answered by what it carries alone. */
export type Answers = (
  asked: Asked,
  signal: AbortSignal,
) => ModelReply | Promise<ModelReply>;

/** A call of a tool known by its name alone: one a port lists, a module's op, an agent another carries. Your own says `tool.calls(..)`. */
export const calls: typeof callsOf = callsOf;

const isTurn = (r: object): boolean =>
  "content" in r &&
  Array.isArray(r.content) &&
  r.content.some((b) => (b as { type?: string } | null)?.type === "tool_call");

export function lowerReply(r: ModelReply): ScriptedReply {
  if (typeof r === "string") return r;
  if (r instanceof ModelCalls) return r.turn;
  if (r instanceof Failed) return { retryable: false, ...asFailure(r) };
  if (!isTurn(r)) return JSON.stringify(r);
  throw new TypeError(
    "a reply is a turn of the scripted adapter, as callTool(..) of core-adapter-inference-scripted gives: write tool.calls(..), or calls(name, ..) for a tool known by its name",
  );
}

export type Scripted = ReturnType<typeof createInferenceScripted>;
/** A model that answers with `replies`, for the `inference` of a `runtime`, a `worker` or a `run`. */
export const scripted =
  (
    replies: readonly ModelReply[] | Answers,
    { clock }: { readonly clock?: () => Date } = {},
  ): ((onDelta: OnDelta) => Scripted) =>
  (onDelta) =>
    createInferenceScripted({
      script:
        typeof replies === "function"
          ? async (asked, signal) => lowerReply(await replies(asked, signal))
          : replies.map((r) => lowerReply(r)),
      onDelta,
      ...(clock ? { clock } : {}),
    });

/** A reply with what a plain one cannot say: several calls at once, what it thought before, what it cost. */
export function says(
  reply: string | object,
  {
    calls: made = [],
    thinking,
    usage,
  }: {
    readonly calls?: readonly ModelCalls[];
    readonly thinking?: string;
    readonly usage?: NonNullable<ScriptedTurn["usage"]>;
  } = {},
): ModelCalls {
  const text = typeof reply === "string" ? reply : JSON.stringify(reply);
  const thought =
    thinking === undefined ? [] : [{ type: "thinking" as const, thinking }];
  return new ModelCalls({
    content: [
      ...thought,
      ...(text === "" ? [] : [{ type: "text" as const, text }]),
      ...made.flatMap((c) => c.turn.content),
    ],
    ...(usage ? { usage } : {}),
  });
}
