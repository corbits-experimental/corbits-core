// Tools and what runs them, wherever they run: a Tools port
// (`createToolsFromHandlers`), a sidecar process (`runSidecar`) or the in-process
// isolation adapter (`heldTools`). The reference sidecar runs from the
// source text of these functions (`sidecarChildSource`), so each refers only
// to globals and to the others by name.

import {
  ToolResult,
  type GrantRef,
  type PortContext,
  type ResultContent,
  type ToolCall,
  type ToolDefinition,
} from "@corbits-experimental/core-protocol";

// The keys of a result a handler may set, read off the protocol's schema so
// they follow it; the sidecar's source carries them as a literal.
export const RESULT_KEYS: readonly string[] = ToolResult.props
  .map(({ key }) => String(key))
  .filter((key) => key !== "callId");

// What a handler is given beside the call's arguments.
export interface ToolUse {
  // The whole call, for a handler that needs its id.
  readonly call: ToolCall;
  readonly grants: readonly GrantRef[];
  readonly signal: AbortSignal;
  // The text of the material delivered under `name` to the sidecar the tool
  // runs in; undefined outside a sidecar, or for a name
  // nothing was delivered under.
  credential(name: string): string | undefined;
  // The run and intent the call serves, the run's director, and whom the
  // run is for (`principal`, `labels`), in a sidecar process too (§4.7's `call`
  // carries it).
  readonly context: PortContext;
}

// What a handler answers: the content alone (a string, blocks or a
// structured value), or a result without the call id, to set `isError`,
// `error`, `detail` or `pending` itself. An object is read as a result when
// every key it has is a result's and it has `content` or `pending`; a
// pending result needs no `content`, since the answer to it becomes the
// call's. A throw is the tool's own failure.
export type ToolAnswer =
  | ResultContent
  | (Omit<ToolResult, "callId" | "content"> & { content?: ResultContent });

export type ToolHandler = (
  args: Record<string, unknown>,
  use: ToolUse,
) => ToolAnswer | Promise<ToolAnswer>;

// The one shape a tool is given in wherever it is offered or run: the
// definition the model is offered, with the handler that answers it.
export type Tool = ToolDefinition & { readonly handler: ToolHandler };

// A handler's answer as the call's result (see ToolAnswer); an answer that
// is none of those is the handler's mistake, named for whoever wrote it.
export function resultOf(call: ToolCall, answer: unknown): ToolResult {
  const callId = call.id;
  if (typeof answer === "string" || Array.isArray(answer)) {
    return { callId, content: answer as ResultContent };
  }
  const named = `tool ${call.name}'s handler`;
  if (typeof answer !== "object" || answer === null) {
    const was = answer === null ? "null" : typeof answer;
    throw new TypeError(
      `${named} answered ${was}; answer a string, an object or { content }`,
    );
  }
  const fields = new Set(RESULT_KEYS);
  const keys = Object.keys(answer);
  if (keys.length === 0 || !keys.every((key) => fields.has(key))) {
    return { callId, content: answer as ResultContent };
  }
  if ("pending" in answer) {
    return { content: "", ...(answer as object), callId };
  }
  if (!("content" in answer)) {
    throw new TypeError(`${named} answered a result without content`);
  }
  return { ...(answer as Omit<ToolResult, "callId">), callId };
}

type Found = ToolHandler | undefined | Promise<ToolHandler | undefined>;

// A call answered as `tools.run` answers by the handler
// `find` gives for its name: an unknown name is an error result coded
// `not-found`, a throw (finding or running) an error result with its
// message. A handler found synchronously starts in this tick, so it sees an
// abort that comes right after.
export async function answerCall(
  call: ToolCall,
  find: (name: string) => Found,
  use: Omit<ToolUse, "call">,
): Promise<ToolResult> {
  const fail = (message: string, code?: string): ToolResult => ({
    callId: call.id,
    content: message,
    isError: true,
    ...(code === undefined ? {} : { error: { code, message } }),
  });
  try {
    const found = find(call.name);
    const handler = found instanceof Promise ? await found : found;
    if (handler === undefined) {
      return fail(`unknown tool: ${call.name}`, "not-found");
    }
    return resultOf(call, await handler(call.arguments, { ...use, call }));
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

// One sidecar's tools and the material they read, by the name it was
// delivered under.
export interface HeldTools {
  // Holds what `open` opens under `name`, unless that name already holds the
  // envelope with this hash; a throw from `open` leaves the name as it was.
  hold(
    name: string,
    envelopeHash: string,
    open: () => Promise<Uint8Array>,
  ): Promise<void>;
  // Runs a call, its handler's `credential` reading what is held.
  run(
    call: ToolCall,
    use: Omit<ToolUse, "call" | "credential">,
  ): Promise<ToolResult>;
  clear(): void;
}

// What a sidecar holds and runs, shared by `runSidecar` and the in-process
// isolation adapter so a tool reads material the same way in both. The
// material is never handed to anything but a handler that asks by name.
export function heldTools(tools: readonly Tool[]): HeldTools {
  const handlers = new Map(tools.map((t) => [t.name, t.handler]));
  const held = new Map<string, Uint8Array>();
  const hashes = new Map<string, string>();
  const decoder = new TextDecoder();
  const credential = (name: string): string | undefined => {
    const material = held.get(name);
    return material === undefined ? undefined : decoder.decode(material);
  };
  return {
    async hold(name, envelopeHash, open) {
      if (hashes.get(name) === envelopeHash) return;
      held.set(name, await open());
      hashes.set(name, envelopeHash);
    },
    run: (call, use) =>
      answerCall(call, (name) => handlers.get(name), { ...use, credential }),
    clear() {
      held.clear();
      hashes.clear();
    },
  };
}
