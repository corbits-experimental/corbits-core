import { ofKind, type Event } from "@corbits-experimental/core-protocol";

const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

// Whether a person said yes at the last gate about this call.
function isApproved(log: readonly Event[], callId: string): boolean {
  const gateId = ofKind(log, "gate.opened").findLast(
    ({ data }) => data.type === "approval" && data.call?.id === callId,
  )?.data.gateId;
  return ofKind(log, "input.answer").some(
    ({ data }) => data.gateId === gateId && data.answer.decision === "approved",
  );
}

type Decided = Extract<Event, { kind: "intent.access.decide" }>;
const isAbout =
  (call: { id: string; arguments: unknown }, tool: string) =>
  ({ data: { input } }: Decided): boolean => {
    const { callId, arguments: args } = (input.context ?? {}) as {
      callId?: string;
      arguments?: unknown;
    };
    return (
      input.action === `tool:${tool}` &&
      callId === call.id &&
      same(args, call.arguments)
    );
  };

/** Whether the log says that access was asked for the call this intent makes, with these arguments, and that it was let through. */
export function wasAsked(
  log: readonly Event[],
  intentId: string,
  tool: string,
): boolean {
  const made = [
    ...ofKind(log, "intent.tools.run"),
    ...ofKind(log, "intent.isolation.call"),
  ].find((e) => e.data.intentId === intentId);
  if (!made) return false;
  const { call } = made.data.input;
  const before = log.filter((e) => e.seq < made.seq);
  const asked = ofKind(before, "intent.access.decide").findLast(
    isAbout(call, tool),
  );
  if (!asked) return false;
  const said = ofKind(before, "outcome.access.decide").find(
    (e) => e.data.intentId === asked.data.intentId,
  )?.data.result;
  if (!said?.ok) return false;
  const { decision } = said.output;
  return (
    decision === "allow" || (decision === "ask" && isApproved(before, call.id))
  );
}
