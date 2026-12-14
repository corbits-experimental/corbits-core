import {
  aborted,
  BytesAbsent,
  failed,
  hasBytes,
  fnv1a64,
  hydrateInput,
  isModuleEvent,
  portContext,
  redactOutcome,
  thrownMessage,
  transientOf,
  type AnyIntentEvent,
  type Director,
  type ModuleIntentEvent,
  type DrivenPortName,
  type IntentEvent,
  type OpName,
  type PortContext,
  type PortIssued,
  type PortOutput,
  type PortResult,
  type Ports,
  type BytesReader,
  type RunId,
  type RunState,
  moduleCall,
} from "@corbits-experimental/core-protocol";
import type { Draft, Rejection } from "./batch.ts";
import { putOutput } from "./bytes.ts";

type Op = (
  input: unknown,
  context: PortContext,
  signal: AbortSignal,
) => Promise<PortResult<unknown>>;

type AnyOp = OpName<DrivenPortName>;

function route(intent: IntentEvent): [DrivenPortName, string] {
  const [, port, op] = intent.kind.split(".");
  return [port as DrivenPortName, op ?? ""];
}

function outcome(intent: AnyIntentEvent, result: PortResult<unknown>): Draft {
  return {
    kind: `outcome.${intent.kind.slice("intent.".length)}`,
    causationId: intent.id,
    data: { intentId: intent.data.intentId, result },
  };
}

export interface CallDeps {
  readonly ports: Partial<Pick<Ports, DrivenPortName>> &
    Readonly<Record<string, unknown>>;
  readonly runId: RunId;
  // Process-lifetime memory of what the log must not carry (sealed
  // envelopes, by hash), shared by every run this executor drives. Losing it
  // is recoverable: a deliver without its envelope records `envelope-lost`
  // and the director seals again.
  readonly envelopes: Map<string, string>;
  // undefined: nothing resolves the run's directorRef.
  readonly director: Director | undefined;
  // How the run's ports read the bytes its values name.
  readonly bytes: BytesReader;
}

// A port answered bytes and the executor has nowhere to put them.
const NO_BLOBS = failed({
  code: "port-error",
  message: "the port answered bytes and this executor has no blob store",
});

// An output's bytes put into the run, so the outcome names them. Only an
// output that hands bytes over waits on it, so every other outcome lands
// as soon as its port answers.
async function withPut(
  deps: CallDeps,
  result: PortResult<unknown> & { ok: true },
  signal: AbortSignal,
): Promise<PortResult<unknown>> {
  const blobs = deps.ports.blobs as Pick<Ports["blobs"], "put"> | undefined;
  const output = await putOutput(blobs, deps.runId, result.output, signal);
  return output === undefined && result.output !== undefined
    ? NO_BLOBS
    : { ok: true, output };
}

// The call an intent makes, or the outcome it has without one.
type Call = (signal: AbortSignal) => Promise<PortResult<unknown>>;

// A module's op, on the adapter given under the module's name, with the
// call's idempotency key as its intent names it, or one no other run's
// call shares.
function moduleCallOf(
  deps: CallDeps,
  intent: ModuleIntentEvent,
  state: RunState,
): Call | PortResult<unknown> {
  const call = moduleCall(deps.director, deps.ports, intent.kind);
  if (!call) return missing(intent.kind.slice("intent.".length), "");
  const { intentId, key = `${deps.runId}/${intentId}`, input } = intent.data;
  const context = { ...portContext(state, intentId, deps.bytes), key };
  return (signal) => call(input, context, signal);
}

// `state` is the run's state as of the intent, which an input that names
// part of the log is hydrated from.
function portCallOf(
  deps: CallDeps,
  intent: IntentEvent,
  state: RunState,
): Call | PortResult<unknown> {
  const [port, op] = route(intent);
  const hydrated = hydrateInput(
    port,
    op as AnyOp,
    intent.data.input as PortIssued<DrivenPortName, AnyOp>,
    { transient: { envelopes: deps.envelopes }, state },
  );
  // Nothing to send the port; the failure is the outcome.
  if (!hydrated.ok) return hydrated;
  const adapter = deps.ports[port] as Readonly<Record<string, Op>> | undefined;
  if (adapter === undefined) return missing(port, op);
  const context = portContext(state, intent.data.intentId, deps.bytes);
  return async (signal) => {
    const result = await adapter[op]!(hydrated.output, context, signal);
    if (!result.ok) return result;
    const { envelopes } = transientOf(
      port,
      op as AnyOp,
      result.output as never,
    );
    for (const [hash, envelope] of envelopes ?? []) {
      deps.envelopes.set(hash, envelope);
    }
    // Delivered: the sidecar holds it now, so this process need not.
    if (port === "isolation" && op === "deliver") {
      const { envelopeHash } = result.output as PortOutput<
        "isolation",
        "deliver"
      >;
      deps.envelopes.delete(envelopeHash);
    }
    const output = redactOutcome(port, op as AnyOp, result.output as never);
    return { ok: true, output };
  };
}

// Never rejects: a port that throws (aborted, or a programming error in the
// adapter) still gets an outcome, so its intent does not stay in flight.
export async function callPort(
  deps: CallDeps,
  call: { intent: AnyIntentEvent; state: RunState },
  signal: AbortSignal,
): Promise<Draft> {
  const { intent, state } = call;
  const made = isModuleEvent(intent)
    ? moduleCallOf(deps, intent, state)
    : portCallOf(deps, intent, state);
  if (typeof made !== "function") return outcome(intent, made);
  // The run ended before the call began: it is not worth starting.
  if (signal.aborted) return abortedOutcome(intent);
  try {
    const result = await made(signal);
    if (!result.ok || !hasBytes(result.output)) return outcome(intent, result);
    return outcome(intent, await withPut(deps, result, signal));
  } catch (error) {
    if (error instanceof BytesAbsent) {
      const { code, message } = error;
      return outcome(intent, failed({ code, message }));
    }
    const code = signal.aborted ? "aborted" : "port-error";
    return outcome(intent, failed({ code, message: thrownMessage(error) }));
  }
}

// A node with no tools port has no tools to list.
function missing(port: string, op: string): PortResult<unknown> {
  if (port === "tools" && op === "list") {
    return { ok: true, output: { tools: [] } };
  }
  return failed({ message: `no adapter for ${port}`, code: "port-error" });
}

// An output the protocol cannot record is the intent's failed outcome, which
// names the field as the op's output, not by its path in the event.
// An output that is too large keeps its own words, which say how to fix it.
export function unrecordable(intent: AnyIntentEvent, why: Rejection): Draft {
  if (why.code)
    return outcome(intent, failed({ code: why.code, message: why.message }));
  const op = intent.kind.slice("intent.".length);
  const issues = why.message.replaceAll("data.result.output.", "");
  const message = `${op} answered an output the protocol cannot record: ${issues}`;
  return outcome(intent, failed({ code: "invalid-output", message }));
}

export function interrupted(intent: AnyIntentEvent): Draft {
  const message = `${intent.kind} was in flight when its executor stopped`;
  // The call may have landed: calling it again could do it twice.
  return outcome(
    intent,
    failed({ code: "interrupted", message, retryable: false }),
  );
}

export function abortedOutcome(intent: AnyIntentEvent): Draft {
  return outcome(intent, aborted());
}

export const isStop = (intent: AnyIntentEvent): boolean =>
  intent.kind === "intent.isolation.stop";

// A run's sidecars end with it: the batch that ends it
// stops every one still live, whatever the director decided.
export function sidecarStops(state: RunState): Draft[] {
  return state.isolation
    .filter((sidecar) => sidecar.status === "live")
    .map(({ sidecarId }) => ({
      kind: "intent.isolation.stop",
      data: { intentId: `stop-${fnv1a64(sidecarId)}`, input: { sidecarId } },
    }));
}
