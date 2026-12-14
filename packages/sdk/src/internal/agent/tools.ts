import {
  parse,
  type Failure,
  type GateView,
  type GrantRef,
  type InputEvent,
  type ModuleIntentEvent,
  type ModuleOutcomeEvent,
  type OutcomeEvent,
  type ToolCall,
} from "@corbits-experimental/core-protocol";
import { answerContent } from "../common.ts";
import type { Draft } from "../draft.ts";
import { safeId } from "../ids.ts";
import {
  asText,
  callIndex,
  openCalls,
  toolResultTurn,
} from "./conversation.ts";
import { isAfter, isBefore } from "./seams.ts";
import { answered, infer, refuse, settle } from "./inference.ts";
import { opCallIndex, ready, startSidecar, waitingCalls } from "./sidecar.ts";
import { accessAsked, deniedName, spawnCall } from "./spawn.ts";
import type { Agent } from "./spec.ts";

function failed(agent: Agent, d: Draft, call: ToolCall, error: Failure): void {
  refuse(agent, d, call, `${call.name} failed: ${error.message}`);
}

function slot(d: Draft, call: ToolCall): string {
  return `${String(d.head)}-${String(callIndex(d.state, call.id))}`;
}

// A call's gate with `gateTimeoutMs` has a timer of its own, named for it,
// which refuses the call if it fires before anyone answers.
const EXPIRE = "expire-";

const timerOf = (gateId: string): string => safeId(`${EXPIRE}${gateId}`);

function openCallGate(
  agent: Agent,
  d: Draft,
  gate: {
    readonly gateId: string;
    readonly type: "answer" | "approval";
    readonly call: ToolCall;
    readonly reason?: string;
  },
  request: unknown,
): void {
  const { gateId, type, ...holds } = gate;
  const ms = agent.gateTimeoutMs;
  if (ms === undefined) return d.gate(gateId, type, holds, request);
  const expiresAt = new Date(d.now + ms).toISOString();
  d.gate(gateId, type, { ...holds, expiresAt }, request);
  d.timer(timerOf(gateId), expiresAt);
}

// The open gate a deadline timer is for, if it is one.
function expiredGate(d: Draft, timerId: string): GateView | undefined {
  if (!timerId.startsWith(EXPIRE)) return undefined;
  return d.state.gates.find((gate) => timerOf(gate.gateId) === timerId);
}

// A call of a module's op or of a run tool whose arguments do not fit its
// input is answered as a tool error the model reads, and never asked of
// access.
function fits(agent: Agent, d: Draft, call: ToolCall): boolean {
  const shape =
    agent.ops?.[call.name]?.input ?? agent.spawns?.[call.name]?.input;
  const args = shape && parse(shape, call.arguments);
  if (!args || args.ok) return true;
  refuse(agent, d, call, `${call.name}: ${args.issues.join("; ")}`);
  return false;
}

// What access is asked of a call; a run tool's whose address is none is
// refused instead.
function asked(agent: Agent, d: Draft, call: ToolCall) {
  const ask = accessAsked(agent.spawns?.[call.name], call);
  if (!ask.ok) refuse(agent, d, call, ask.why);
  return ask.ok ? ask : undefined;
}

// Calls nothing is doing anything about go to access; every decide but a
// cancel ends here. With isolation they wait for a ready sidecar first, and
// one is started if none is live or starting.
export function dispatchCalls(agent: Agent, d: Draft): void {
  const waiting = d.ended ? [] : waitingCalls(d);
  const calls = waiting.filter((call) => fits(agent, d, call));
  if (calls.length === 0) return;
  if (agent.isolation && !ready(agent, d.state)) return startSidecar(agent, d);
  for (const call of calls) {
    const ask = asked(agent, d, call);
    if (!ask) continue;
    const { action, context } = ask;
    const resource = `run:${d.runId}`;
    const request = { agent: `agent:${agent.id}`, action, resource, context };
    d.issue("access", "decide", request, `access-${slot(d, call)}`);
  }
}

// A call allowed while its sidecar is not ready (lost since access) is left
// waiting, so it is authorized again once a new one is ready.
function runTool(
  agent: Agent,
  d: Draft,
  call: ToolCall,
  grants: GrantRef[],
): void {
  const id = `tool-${slot(d, call)}`;
  const op = agent.ops?.[call.name];
  // Its arguments fit the op's input before access was asked.
  if (op) return d.module(op.issue(call.arguments, id));
  const spawn = agent.spawns?.[call.name];
  if (spawn) return spawnCall(agent, d, call, spawn);
  const sidecar = ready(agent, d.state);
  if (!agent.isolation) d.issue("tools", "run", { call, grants }, id);
  else if (sidecar) {
    const input = { sidecarId: sidecar.sidecarId, call, grants };
    d.issue("isolation", "call", input, id);
  }
}

// The outcome of a module's op a tool call asked for: the call is the one at
// the index its intent id carries, in the turn still waiting on it.
export function onOp(
  agent: Agent,
  d: Draft,
  event: ModuleOutcomeEvent,
  intent: ModuleIntentEvent,
): void {
  // A seam is asked again on what it held the request or the reply for.
  const { intentId } = intent.data;
  if (isBefore(intentId)) return infer(agent, d);
  if (isAfter(intentId)) return settle(agent, d);
  const index = opCallIndex(intentId);
  const call = openCalls(d.state).find(
    (open) => callIndex(d.state, open.id) === index,
  );
  if (!call) return;
  const { result } = event.data;
  if (!result.ok) return failed(agent, d, call, result.error);
  const shown = agent.results?.[call.name];
  const content = shown ? shown(result.output) : asText(result.output);
  answered(agent, d, toolResultTurn({ callId: call.id, content }, d.at));
}

function openCall(d: Draft, callId: unknown): ToolCall | undefined {
  return openCalls(d.state).find((call) => call.id === callId);
}

export function onAccess(
  agent: Agent,
  d: Draft,
  event: OutcomeEvent<"access", "decide">,
  callId: unknown,
): void {
  const call = openCall(d, callId);
  if (!call) return;
  const { result } = event.data;
  if (!result.ok) {
    const why = `Authorization for ${call.name} failed: ${result.error.message}`;
    return refuse(agent, d, call, why);
  }
  const { decision, matched = [], reason, request } = result.output;
  // The access port's reason is shown to whoever answers the gate, and to
  // the model when the call is denied.
  const why = reason === undefined ? {} : { reason };
  if (decision === "allow") runTool(agent, d, call, matched);
  else if (decision === "ask") {
    const gateId = `approval-${slot(d, call)}`;
    openCallGate(agent, d, { gateId, type: "approval", call, ...why }, request);
  } else {
    const what = deniedName(agent.spawns?.[call.name], call);
    const denied = `Permission denied: ${what} is not allowed`;
    refuse(agent, d, call, reason ? `${denied}: ${reason}` : `${denied}.`);
  }
}

// A call lost with its sidecar is answered as an error like any failed
// call; the next call that needs a sidecar starts a new one.
export function onTool(
  agent: Agent,
  d: Draft,
  event: OutcomeEvent<"tools", "run"> | OutcomeEvent<"isolation", "call">,
  issued: { call: ToolCall },
): void {
  const { result } = event.data;
  const call = openCall(d, issued.call.id);
  if (!call) return;
  if (!result.ok) return failed(agent, d, call, result.error);
  const { pending } = result.output.result;
  if (pending) {
    const gateId = `answer-${slot(d, call)}`;
    openCallGate(agent, d, { gateId, type: "answer", call }, pending.request);
  } else {
    const turn = toolResultTurn(
      { ...result.output.result, callId: call.id },
      d.at,
    );
    answered(agent, d, turn);
  }
}

// An answer resumes the call parked behind its gate: an approval runs it or
// answers it with the refusal, an answer gate takes the answer's content as
// its result.
export function onAnswer(
  agent: Agent,
  d: Draft,
  event: InputEvent<"input.answer">,
): void {
  const { gateId, answer: reply } = event.data;
  const gate = d.clear(gateId);
  if (!gate) return;
  if (isBefore(gateId)) return infer(agent, d, reply);
  if (isAfter(gateId)) return settle(agent, d, reply);
  // The deadline goes with the gate, so the run is not left waiting on a
  // timer that means nothing now.
  d.clearTimer(timerOf(gateId));
  const call = gate.call && openCall(d, gate.call.id);
  if (!call) return;
  if (gate.type !== "approval") {
    const content = answerContent(reply);
    return answered(
      agent,
      d,
      toolResultTurn({ callId: call.id, content }, d.at),
    );
  }
  if (reply.decision === "approved") return runTool(agent, d, call, []);
  // A person's reason is usually a sentence already.
  const reason = reply.reason?.trim() ?? "";
  const why =
    reason === "" ? "." : `: ${reason}${/[.!?]$/u.test(reason) ? "" : "."}`;
  refuse(agent, d, call, `The request to run ${call.name} was declined${why}`);
}

// A call's gate whose deadline came first: it clears, and the call is
// refused as one nobody answered.
export function onExpired(agent: Agent, d: Draft, timerId: string): void {
  const gate = expiredGate(d, timerId);
  if (!gate) return;
  d.clear(gate.gateId);
  const call = gate.call && openCall(d, gate.call.id);
  if (call) {
    refuse(
      agent,
      d,
      call,
      `The request to run ${call.name} was not answered in time.`,
    );
  }
}
