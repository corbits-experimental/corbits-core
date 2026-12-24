import {
  isModuleKind,
  type Failure,
  type IntentEvent,
  type OutcomeEvent,
  type RunState,
  type SidecarView,
  type ToolCall,
} from "@corbits-experimental/core-protocol";
import type { Draft } from "../decision/draft.ts";
import { callIndex, openCalls } from "./conversation.ts";
import { linkOf } from "./spawn.ts";
import type { Agent } from "./spec.ts";

// Everything the agent knows of its sidecars is the run's `isolation` view;
// a credential's index rides in the ids of its resolve and seal. The
// executor stops the sidecars when the run ends.
const CREDENTIAL = /^(?:resolve|seal)-\d+-(\d+)$/u;

function current(state: RunState): SidecarView | undefined {
  return state.isolation.findLast((sidecar) => sidecar.status === "live");
}

// The live sidecar once it holds every credential under its name.
export function ready(agent: Agent, state: RunState): SidecarView | undefined {
  const sidecar = current(state);
  const credentials = agent.isolation?.credentials ?? [];
  const held = credentials.every(([name]) => sidecar?.delivered[name]);
  return held ? sidecar : undefined;
}

// What is in flight and what this decide has issued, which the draft's
// state does not fold.
interface Pending {
  readonly kind: string;
  readonly input: unknown;
  readonly intentId?: string | undefined;
}

function pending(d: Draft): Pending[] {
  const issued = d.commands.flatMap((c): Pending[] => {
    if (c.type === "issue") return [{ kind: `intent.${c.port}.${c.op}`, ...c }];
    if (c.type === "module") return [{ ...c, input: c.data }];
    return [];
  });
  const inFlight = d.state.inFlight.map((i): Pending => ({ ...i, ...i.data }));
  return [...inFlight, ...issued];
}

type Issued = { call?: ToolCall; context?: { callId?: unknown } };

// Open calls with no intent, no gate and no child of theirs running: with
// isolation, those waiting for a ready sidecar.
export function waitingCalls(d: Draft): ToolCall[] {
  const handled = new Set<unknown>(d.state.gates.map((gate) => gate.call?.id));
  const spawned = new Set(
    Object.values(d.state.children).map((child) => child.stepId),
  );
  const opCalls = new Set<number>();
  for (const { kind, input, intentId } of pending(d)) {
    const { call, context } = input as Issued;
    handled.add(call?.id ?? context?.callId);
    // A module's op names its call only by the index in its intent id.
    const index = isModuleKind(kind) ? opCallIndex(intentId) : undefined;
    if (index !== undefined) opCalls.add(index);
  }
  return openCalls(d.state).filter(
    (call) =>
      !handled.has(call.id) &&
      !opCalls.has(callIndex(d.state, call.id)) &&
      !spawned.has(linkOf(call)),
  );
}

// The index of the call a module op's intent was issued for (`tool-<head>-
// <index>`), as `runTool` names it.
export function opCallIndex(intentId: string | undefined): number | undefined {
  const index = /^tool-\d+-(\d+)$/u.exec(intentId ?? "")?.[1];
  return index === undefined ? undefined : Number(index);
}

// Starts a sidecar unless one is live (and being prepared) or starting.
export function startSidecar(agent: Agent, d: Draft): void {
  const starting = pending(d).some((i) => i.kind === "intent.isolation.start");
  if (starting || current(d.state)) return;
  const spec = agent.isolation?.spec ?? {};
  d.issue("isolation", "start", { spec }, `start-${String(d.head)}`);
}

function resolve(agent: Agent, d: Draft, index: number): void {
  const handle = agent.isolation?.credentials[index]?.[1];
  if (handle === undefined) return;
  const input = { handle, agent: `agent:${agent.id}` };
  const id = `resolve-${String(d.head)}-${String(index)}`;
  d.issue("secrets", "resolve", input, id);
}

function failPrep(agent: Agent, d: Draft, index: number, error: Failure): void {
  const [name, handle] = agent.isolation?.credentials[index] ?? [];
  const what =
    name === undefined
      ? "its sidecar did not start"
      : `credential ${name} (handle ${String(handle)}) was not delivered`;
  d.fail({ ...error, message: `agent ${agent.id}: ${what}: ${error.message}` });
}

function delivered(
  agent: Agent,
  d: Draft,
  event: OutcomeEvent<"isolation", "deliver">,
  intent: IntentEvent,
): void {
  const { result } = event.data;
  if (result.ok || intent.kind !== "intent.isolation.deliver") return;
  const { sidecarId, name } = intent.data.input;
  // A lost sidecar needs nothing here: the view marks it, and the next call
  // that needs one starts another, which gets every credential again.
  if (sidecarId !== current(d.state)?.sidecarId) return;
  const credentials = agent.isolation?.credentials ?? [];
  const index = credentials.findIndex(([known]) => known === name);
  // The process that sealed it is gone, and its envelope with it.
  if (result.error.code === "envelope-lost") resolve(agent, d, index);
  else failPrep(agent, d, index, result.error);
}

// One hop of preparing a sidecar: start it, then for each credential
// resolve the handle, seal it for the sidecar's key and deliver it under its
// name. A hop for a sidecar since lost or replaced is dropped.
export function prepare(
  agent: Agent,
  d: Draft,
  event: OutcomeEvent<"isolation" | "secrets">,
  intent: IntentEvent,
): void {
  if (event.kind === "outcome.isolation.deliver") {
    return delivered(agent, d, event, intent);
  }
  const index = Number(CREDENTIAL.exec(intent.data.intentId)?.[1] ?? -1);
  const { result } = event.data;
  // An interrupted start may or may not have started; a new one surely does.
  if (!result.ok && result.error.code === "interrupted") {
    return startSidecar(agent, d);
  }
  if (!result.ok) return failPrep(agent, d, index, result.error);
  if ("publicKey" in result.output) {
    const credentials = agent.isolation?.credentials ?? [];
    for (const i of credentials.keys()) resolve(agent, d, i);
    return;
  }
  const sidecar = current(d.state);
  const slot = `${String(d.head)}-${String(index)}`;
  if (sidecar && "credentialId" in result.output) {
    const { publicKey: recipientPublicKey } = sidecar;
    const asking = `agent:${agent.id}`;
    const input = { ...result.output, recipientPublicKey, agent: asking };
    d.issue("secrets", "seal", input, `seal-${slot}`);
  } else if (
    sidecar &&
    "envelopeHash" in result.output &&
    intent.kind === "intent.secrets.seal" &&
    intent.data.input.recipientPublicKey === sidecar.publicKey
  ) {
    const name = agent.isolation?.credentials[index]?.[0] ?? "";
    const { envelopeHash } = result.output;
    const input = { sidecarId: sidecar.sidecarId, envelopeHash, name };
    d.issue("isolation", "deliver", input, `deliver-${slot}`);
  }
}
