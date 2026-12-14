import type {
  InferenceDelta,
  OnDelta,
} from "@corbits-experimental/core-adapter-kit";
import {
  aborted,
  failed,
  type Clock,
  type ContentBlock,
  type Failure,
  type Inference,
  type PortInput,
  type PortOutput,
  type StopReason,
  type TokenUsage,
} from "@corbits-experimental/core-protocol";

type Output = PortOutput<"inference", "complete">;
type ToolCallBlock = Extract<ContentBlock, { type: "tool_call" }>;

// Any block an assistant turn holds; a tool call without an `id` gets one
// from its reply's place (`call-<n>` for the nth, then `call-<n>-2`, ...
// for further calls in the same reply), so a script mentions no ids and a
// replay mints the same ones. An array's nth entry is the nth place; a
// function's reply takes the place of the turn it adds to the request's.
export type ScriptedBlock =
  | Exclude<ContentBlock, ToolCallBlock>
  | (Omit<ToolCallBlock, "id"> & { id?: string });

// One assistant reply. `usage` fills in DEFAULT_USAGE field by field; a
// reply that names no stopReason stops for `tool-use` when it calls a tool,
// else `end`. Its turn is stamped from the adapter's clock when it is sent.
export interface ScriptedTurn {
  content: readonly ScriptedBlock[];
  usage?: Partial<TokenUsage>;
  stopReason?: StopReason;
}

// A turn to answer with, a Failure to fail with, or a string: `say` it.
export type ScriptedReply = string | ScriptedTurn | Failure;
export type InferenceRequest = PortInput<"inference", "complete">;

// A function answers each request from what it carries alone, so any
// process answers it as any other would: a worker that takes a run over
// from a dead one included. It may take its time; an abort while it does
// answers `aborted`.
export type ScriptFunction = (
  request: InferenceRequest,
  signal: AbortSignal,
) => ScriptedReply | Promise<ScriptedReply>;

export interface InferenceScriptedOptions {
  // An array answers the requests of this one adapter in order, then runs
  // out; a function answers every request and never does.
  script: readonly ScriptedReply[] | ScriptFunction;
  // Hears each text, thinking and tool-call block of a reply as deltas of
  // its own, as a provider adapter's `onDelta` hears a stream.
  onDelta?: OnDelta;
  // Stamps each reply's turn; the wall clock by default.
  clock?: Clock;
}

export type InferenceScripted = Inference & {
  // Every request that consumed a reply, in order: what the model was sent.
  readonly requests: readonly InferenceRequest[];
};

// What a reply reports unless it says otherwise, so a run's usage adds up
// predictably: 10 tokens in and 5 out per reply.
export const DEFAULT_USAGE: TokenUsage = {
  input: 10,
  output: 5,
  cacheRead: 0,
  cacheWrite: 0,
  thinking: 0,
};

export interface SayOptions {
  usage?: Partial<TokenUsage>;
  // Thought before the text, as a thinking block ahead of it.
  thinking?: string;
}

// A reply that says `text`.
export function say(text: string, options: SayOptions = {}): ScriptedTurn {
  const { usage, thinking } = options;
  const thought: ScriptedBlock[] =
    thinking === undefined ? [] : [{ type: "thinking", thinking }];
  return {
    content: [...thought, { type: "text", text }],
    ...(usage === undefined ? {} : { usage }),
  };
}

// A reply that calls tool `name` with `args`, none by default.
export function callTool(
  name: string,
  args: Record<string, unknown> = {},
): ScriptedTurn {
  return { content: [{ type: "tool_call", name, arguments: args }] };
}

function emit(
  content: readonly ContentBlock[],
  onDelta: (delta: InferenceDelta) => void,
): void {
  for (const block of content) {
    if (block.type === "text") onDelta({ type: "text", text: block.text });
    if (block.type === "thinking") {
      onDelta({ type: "thinking", thinking: block.thinking });
    }
    if (block.type === "tool_call") {
      // Opened, then its arguments whole, as a provider that delivers a
      // call in one piece streams it.
      const { id, name } = block;
      onDelta({ type: "tool_call", id, name, argumentsJson: "" });
      const argumentsJson = JSON.stringify(block.arguments);
      onDelta({ type: "tool_call", id, name, argumentsJson });
    }
  }
}

function contentOf(reply: ScriptedTurn, position: number): ContentBlock[] {
  let calls = 0;
  return reply.content.map((block): ContentBlock => {
    if (block.type !== "tool_call") return structuredClone(block);
    calls += 1;
    const minted = `call-${String(position)}${calls > 1 ? `-${String(calls)}` : ""}`;
    return structuredClone({ ...block, id: block.id ?? minted });
  });
}

function outputOf(
  reply: ScriptedTurn,
  content: ContentBlock[],
  at: Date,
): Output {
  const calls = content.some((block) => block.type === "tool_call");
  return {
    turn: { role: "assistant", content, at: at.toISOString() },
    usage: { ...DEFAULT_USAGE, ...reply.usage },
    stopReason: reply.stopReason ?? (calls ? "tool-use" : "end"),
  };
}

// The result of `next`, the reply at `position`, its deltas heard by `hear`.
function answer(
  next: ScriptedReply,
  position: number,
  at: Date,
  hear?: (delta: InferenceDelta) => void,
): { ok: true; output: Output } | { ok: false; error: Failure } {
  const reply = typeof next === "string" ? say(next) : next;
  if (!("content" in reply)) return { ok: false, error: reply };
  const content = contentOf(reply, position);
  if (hear !== undefined) emit(content, hear);
  return { ok: true, output: outputOf(reply, content, at) };
}

export function createInferenceScripted(
  options: InferenceScriptedOptions,
): InferenceScripted {
  const { script, onDelta, clock = (): Date => new Date() } = options;
  const requests: InferenceRequest[] = [];
  return {
    requests,
    async complete(input, context, signal) {
      if (signal.aborted) return aborted();
      const hear =
        onDelta && ((delta: InferenceDelta) => onDelta(delta, context));
      if (typeof script === "function") {
        const next = await script(input, signal);
        if (signal.aborted) return aborted();
        requests.push(input);
        return answer(next, input.turns.length + 1, clock(), hear);
      }
      const position = requests.length + 1;
      const next = script[position - 1];
      if (next === undefined) {
        return failed({
          message: "inference script is exhausted",
          code: "script-exhausted",
          retryable: false,
        });
      }
      requests.push(input);
      return answer(next, position, clock(), hear);
    },
  };
}
