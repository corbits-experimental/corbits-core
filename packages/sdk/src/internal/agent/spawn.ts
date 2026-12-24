import {
  isName,
  jsonRef,
  refValue,
  thrownMessage,
  type ChildEnd,
  type ChildView,
  type InputEvent,
  type RunState,
  type ToolCall,
} from "@corbits-experimental/core-protocol";
import { isHeld, spawnWord, type Address } from "../decision/children.ts";
import type { Draft } from "../decision/draft.ts";
import { childRunId, safeId } from "../definition/ids.ts";
import { answered, refuse } from "./inference.ts";
import type { Shown } from "./context.ts";
import type { Args, Spawn } from "./spawn-tool.ts";
import type { Agent } from "./spec.ts";
import {
  asText,
  errorResultTurn,
  openCalls,
  toolCalls,
  toolResultTurn,
} from "./conversation.ts";

// A name, as written or as a function of the arguments answered it.
function nameOf(
  what: string,
  value: string | ((args: Args) => string),
  args: Args,
): string {
  const name = typeof value === "string" ? value : value(args);
  if (typeof name === "string" && isName(name)) return name;
  throw new Error(`its ${what} must be a name, got ${JSON.stringify(name)}`);
}

// Where a call goes, or why it cannot go anywhere, which the model reads.
function spawnAddress(
  spawn: Spawn,
  call: ToolCall,
): { ok: true; address: Address } | { ok: false; why: string } {
  const { child, pool } = spawn;
  try {
    const ref = isHeld(child)
      ? child.ref
      : nameOf("ref", child.ref, call.arguments);
    const where =
      pool === undefined ? undefined : nameOf("pool", pool, call.arguments);
    const { hash } = child;
    return {
      ok: true,
      address: {
        ref,
        ...(hash === undefined ? {} : { hash }),
        ...(where === undefined ? {} : { pool: where }),
      },
    };
  } catch (error) {
    return { ok: false, why: `${call.name}: ${thrownMessage(error)}` };
  }
}

// What access is asked of a call: to run the tool, or, for a run tool, to
// start the director at the address the call gives, in one decision with
// that director's word, or why the call goes
// nowhere.
export function accessAsked(
  spawn: Spawn | undefined,
  call: ToolCall,
):
  | { ok: true; action: string; context: Record<string, unknown> }
  | { ok: false; why: string } {
  const { id: callId, arguments: args } = call;
  if (!spawn) {
    const context = { callId, arguments: args };
    return { ok: true, action: `tool:${call.name}`, context };
  }
  const at = spawnAddress(spawn, call);
  if (!at.ok) return at;
  const { ref, pool } = at.address;
  const context = {
    callId,
    ref,
    ...(pool === undefined ? {} : { pool }),
    tool: call.name,
    arguments: args,
  };
  return { ok: true, action: spawnWord(at.address), context };
}

// What a denial names: the tool, and for a run tool the director's word the
// call asked for, so the model reads where it may not go.
export function deniedName(spawn: Spawn | undefined, call: ToolCall): string {
  const at = spawn && spawnAddress(spawn, call);
  return at?.ok ? `${call.name} (${spawnWord(at.address)})` : call.name;
}

// What links a child to the call that started it: the call's id, as a
// step id, which the child's `child.spawned` carries.
export const linkOf = (call: ToolCall): string => safeId(`call-${call.id}`);

// Starts the child a call asked for, once access allowed it. Waiting, the
// call is answered by the child's end; not waiting, at once, with the
// child's run id.
function startChild(
  d: Draft,
  call: ToolCall,
  spawn: Spawn,
  address: Address,
): Shown | undefined {
  const stepId = linkOf(call);
  const child = childRunId(d.runId, stepId, d.head);
  const { ref: directorRef, hash: directorHash, pool } = address;
  const { scheduleToStartMs } = spawn;
  d.append({
    kind: "child.spawned",
    data: {
      stepId,
      childRunId: child,
      directorRef,
      ...(directorHash === undefined ? {} : { directorHash }),
      ...(pool === undefined ? {} : { pool }),
      ...(scheduleToStartMs === undefined ? {} : { scheduleToStartMs }),
      input: jsonRef(call.arguments),
    },
  });
  return spawn.wait ? undefined : asText({ childRunId: child });
}

// The call that started a child, while the conversation still holds it.
function startedBy(state: RunState, child: ChildView): ToolCall | undefined {
  return state.conversation
    .flatMap((entry) => toolCalls(entry.turn))
    .find((call) => linkOf(call) === child.stepId);
}

function endText(
  child: ChildView,
  end: ChildEnd,
  spawn: Spawn | undefined,
): Shown {
  const said = `run ${child.childRunId} (${child.directorRef}) ${end.status}`;
  if (end.status === "failed") return `${said}: ${end.error?.message ?? ""}`;
  if (end.status !== "completed") return `${said}.`;
  const output = refValue(end.output);
  const shown = spawn?.result ? spawn.result(output) : asText(output);
  return typeof shown === "string"
    ? `${said}: ${shown}`
    : [{ type: "text", text: `${said}:` }, ...shown];
}

// A child's end, reported by its node: the answer to the call still
// waiting on it, or, for a call answered when it started, what the model is
// shown of it (`show` may say otherwise).
function childEnded(
  d: Draft,
  event: InputEvent<"input.childEnded">,
  spawns: Readonly<Record<string, Spawn>> | undefined,
  open: readonly ToolCall[],
):
  | { readonly answer: ReturnType<typeof toolResultTurn> }
  | { readonly show: Shown } {
  const { end } = event.data;
  const child = d.state.children[event.data.childRunId] as ChildView;
  const call = open.find((c) => linkOf(c) === child.stepId);
  const spawn = call && spawns?.[call.name];
  if (!call || !spawn) {
    const by = startedBy(d.state, child);
    return { show: endText(child, end, by && spawns?.[by.name]) };
  }
  if (end.status === "completed") {
    const output = refValue(end.output);
    const content = spawn.result ? spawn.result(output) : asText(output);
    return { answer: toolResultTurn({ callId: call.id, content }, d.at) };
  }
  const why = end.error?.message ?? `run ${child.childRunId} ${end.status}`;
  return {
    answer: errorResultTurn(call.id, `${call.name} failed: ${why}`, d.at),
  };
}

// A run tool's call, allowed: the child starts at the address the call
// gives, the same as when access was asked.
export function spawnCall(
  agent: Agent,
  d: Draft,
  call: ToolCall,
  spawn: Spawn,
): void {
  const at = spawnAddress(spawn, call);
  if (!at.ok) return refuse(agent, d, call, at.why);
  const content = startChild(d, call, spawn, at.address);
  if (content === undefined) return;
  answered(agent, d, toolResultTurn({ callId: call.id, content }, d.at));
}

// A child's end answers the call that waits on it, and is shown as the call
// that did not wait says. Undefined: the call was answered, and nothing is
// shown.
export function onChildEnded(
  agent: Agent,
  d: Draft,
  event: InputEvent<"input.childEnded">,
): { readonly fallback?: Shown } | undefined {
  const ended = childEnded(d, event, agent.spawns, openCalls(d.state));
  if ("show" in ended) return { fallback: ended.show };
  answered(agent, d, ended.answer);
  return undefined;
}
