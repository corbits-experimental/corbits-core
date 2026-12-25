import {
  lastReply,
  parentOf,
  parse,
  refValue,
  ResultContent,
  textRef,
  Turn,
  type RunState,
  type ToolCall,
  type ToolResult,
} from "@corbits-experimental/core-protocol";
import { safeId } from "../definition/ids.ts";
import { isRecord } from "../definition/json.ts";
import type { Draft } from "../decision/draft.ts";
import { contextOf, type Shown } from "./context.ts";
import type { Agent } from "./spec.ts";

// A user turn of what is shown; text always makes one, an empty list none.
export function shownTurn(shown: string, at: string): Turn;
export function shownTurn(shown: Shown, at: string): Turn | undefined;
export function shownTurn(shown: Shown, at: string): Turn | undefined {
  if (typeof shown === "string") {
    return { role: "user", content: [{ type: "text", text: shown }], at };
  }
  return shown.length > 0
    ? { role: "user", content: [...shown], at }
    : undefined;
}

// What is shown as is: text, or a list of text and media blocks (a
// person's answer passed on by a workflow), so media stays media. An empty
// list is no blocks to show.
export function shownOf(value: unknown): Shown | undefined {
  if (typeof value === "string") return value;
  const blocks = parse(ResultContent, value);
  if (!blocks.ok || !Array.isArray(blocks.value)) return undefined;
  return blocks.value.length > 0 ? blocks.value : undefined;
}

export function asText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value ?? null);
}

// What breaks the pairing of calls and results among `turns`, if anything
// does: a provider refuses a call sent without its result and a result
// sent without its call, and an open call would be taken for one the run
// itself made.
export function unpaired(turns: readonly Turn[]): string | undefined {
  const called = new Set<string>();
  for (const { content } of turns) {
    for (const block of content) {
      if (block.type === "tool_result" && !called.delete(block.callId)) {
        return `the result for ${block.callId} follows no call of it`;
      }
    }
    for (const block of content) {
      if (block.type === "tool_call") called.add(block.id);
    }
  }
  const [open] = called;
  return open === undefined ? undefined : `the call ${open} has no result`;
}

export function toolResultTurn(
  result: Pick<ToolResult, "callId" | "content" | "detail" | "isError">,
  at: string,
): Turn {
  return {
    role: "user",
    content: [
      {
        type: "tool_result",
        callId: result.callId,
        content: Array.isArray(result.content)
          ? result.content
          : [{ type: "text", text: asText(result.content) }],
        ...(result.detail === undefined ? {} : { detail: result.detail }),
        ...(result.isError ? { isError: true } : {}),
      },
    ],
    at,
  };
}

export function errorResultTurn(
  callId: string,
  message: string,
  at: string,
): Turn {
  return toolResultTurn({ callId, content: message, isError: true }, at);
}

export function toolCalls(turn: Turn): ToolCall[] {
  return turn.content.flatMap((block) =>
    block.type === "tool_call"
      ? [{ id: block.id, name: block.name, arguments: block.arguments }]
      : [],
  );
}

// The ids of the calls a turn holds results for.
export function answeredIn(turn: Turn): string[] {
  return turn.content.flatMap((block) =>
    block.type === "tool_result" ? [block.callId] : [],
  );
}

// What links a child to the call that started it: the call's id, as a
// step id, which the child's `child.spawned` carries.
export const linkOf = (call: ToolCall): string => safeId(`call-${call.id}`);

function lastAssistant(state: RunState): number {
  return state.conversation.findLastIndex(
    (entry) => entry.turn.role === "assistant",
  );
}

// The calls of the latest assistant turn that no later turn answers yet.
export function openCalls(state: RunState): ToolCall[] {
  const at = lastAssistant(state);
  const assistant = state.conversation[at];
  if (!assistant) return [];
  const answered = new Set(
    state.conversation.slice(at + 1).flatMap((entry) => answeredIn(entry.turn)),
  );
  return toolCalls(assistant.turn).filter((call) => !answered.has(call.id));
}

export function callIndex(state: RunState, callId: string): number {
  const assistant = state.conversation[lastAssistant(state)];
  if (!assistant) return -1;
  return toolCalls(assistant.turn).findIndex((call) => call.id === callId);
}

// Anything still in motion means a new message joins the conversation and
// is answered by the cycle already running, not by a second one.
export function busy(state: RunState): boolean {
  return (
    state.inFlight.length > 0 ||
    state.gates.length > 0 ||
    state.timers.some((timer) => !timer.fired) ||
    openCalls(state).length > 0
  );
}

// An open conversation with an end completes once it holds whenever the
// agent would wait, with its last reply.
export function endConversation(agent: Agent, d: Draft): void {
  const issued = d.commands.some(
    (c) =>
      c.type === "issue" ||
      (c.type === "module" && c.kind.startsWith("intent.")),
  );
  if (!agent.conversation || d.ended || issued || busy(d.state)) return;
  if (!agent.conversation.until(contextOf(agent, d))) return;
  const reply = lastReply(d.state);
  d.complete(reply === undefined ? undefined : textRef(reply));
}

// The keys of a message-like trigger: a payload with either is that shape,
// and nothing else, so a domain object never loses fields by a key's name.
const SHAPED = new Set(["content", "conversation"]);

// The turns a run opens on, or why it cannot. A root run opens from its
// trigger's payload and a child run from its parent's input, read alike:
// text or blocks as one user turn, a message-like
// `{ content?, conversation? }`, or anything else as JSON.
export function opening(state: RunState, at: string): Turn[] | string {
  const parent = parentOf(state);
  const value = parent ? refValue(parent.input) : state.status.trigger?.payload;
  const asTurns = (said: Shown): Turn[] => {
    const turn = shownTurn(said, at);
    return turn ? [turn] : [];
  };
  const given = shownOf(value);
  if (given !== undefined) return asTurns(given);
  if (!isRecord(value)) return asTurns(asText(value));
  const keys = Object.keys(value);
  if (!keys.some((key) => SHAPED.has(key))) return asTurns(asText(value));
  const other = keys.find((key) => !SHAPED.has(key));
  if (other !== undefined) {
    return `${other} beside content or conversation; send { content, conversation? } alone, or the object under another key`;
  }
  const content =
    value["content"] === undefined ? "" : shownOf(value["content"]);
  if (content === undefined) {
    return "content must be text or a list of text and media blocks";
  }
  if (!("conversation" in value)) return asTurns(content);
  const prior = parse(Turn.array(), value["conversation"]);
  if (!prior.ok) return `conversation: ${prior.issues.join("; ")}`;
  const wrong = unpaired(prior.value);
  if (wrong !== undefined) return `conversation: ${wrong}`;
  const own = value["content"] === undefined ? [] : asTurns(content);
  return [...prior.value, ...own];
}
