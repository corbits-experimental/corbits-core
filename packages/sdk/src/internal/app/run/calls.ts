import {
  ofKind,
  refValue,
  textOf,
  type Event,
} from "@corbits-experimental/core-protocol";
import type { Called } from "./types.ts";

/** A call as the log tells of it: `content` is what the model read of the answer. */
export interface Call extends Omit<Called, "output"> {
  readonly content?: unknown;
}
interface Block {
  readonly type: string;
  readonly id?: string;
  readonly callId?: string;
  readonly name?: string;
  readonly arguments?: unknown;
  readonly content?: unknown;
}
interface Asked {
  readonly seq: number;
  readonly id: string;
  readonly call: Pick<Call, "tool" | "input">;
  /** The intent that made it, once it was made. */
  readonly intentId?: string | undefined;
}
const said = (block: Block): string => textOf(block.content as never);

const blocksIn = (
  log: readonly Event[],
): { readonly seq: number; readonly block: Block }[] =>
  ofKind(log, "turn.appended").flatMap(({ seq, data }) =>
    (Array.isArray(data.turn.content) ? data.turn.content : []).map(
      (block) => ({ seq, block: block as Block }),
    ),
  );

// A tool that runs in a sandbox is called there.
const madeIn = (log: readonly Event[]): Asked[] =>
  [...ofKind(log, "intent.tools.run"), ...ofKind(log, "intent.isolation.call")]
    .toSorted((a, b) => a.seq - b.seq)
    .map(({ seq, data: { intentId, input } }) => ({
      seq,
      id: input.call.id,
      call: { tool: input.call.name, input: input.call.arguments },
      intentId,
    }));

// What a person answered is in the input that closed the call's gate.
function answered(log: readonly Event[], callId: string): unknown {
  const gate = ofKind(log, "gate.opened").findLast(
    ({ data }) => data.type === "answer" && data.call?.id === callId,
  );
  if (!gate) return undefined;
  const { gateId } = gate.data;
  const input = ofKind(log, "input.answer").find(
    ({ data }) => data.gateId === gateId,
  );
  if (!input) return undefined;
  const { content, reason } = input.data.answer;
  return content ?? reason ?? "";
}

// An agent or a workflow that a model called is a child of the run, and how it ended is how the call did.
function childEnded(
  log: readonly Event[],
  callId: string,
): Pick<Call, "content" | "error"> | undefined {
  const child = ofKind(log, "child.spawned").find(
    ({ data }) => data.stepId === `call-${callId}`,
  )?.data.childRunId;
  if (child === undefined) return undefined;
  const end = ofKind(log, "input.childEnded").find(
    ({ data }) => data.childRunId === child,
  )?.data.end;
  if (!end) return {};
  if (end.status === "completed") return { content: refValue(end.output) };
  const message = `it ${end.status}`;
  return { error: end.error ?? { code: `child-${end.status}`, message } };
}

// A call a person or a policy refused was never made: its answer is in the conversation alone.
function unmade(
  log: readonly Event[],
  { id, call }: Asked,
  reply: Block | undefined,
): Call {
  const child = childEnded(log, id);
  if (child) return { ...call, ...child };
  return reply
    ? { ...call, error: { code: "denied", message: said(reply) } }
    : call;
}

function ended(
  log: readonly Event[],
  asked: Asked,
  reply: Block | undefined,
): Call {
  const { id, call, intentId } = asked;
  if (intentId === undefined) return unmade(log, asked, reply);
  const outcome = [
    ...ofKind(log, "outcome.tools.run"),
    ...ofKind(log, "outcome.isolation.call"),
  ].find((e) => e.data.intentId === intentId)?.data.result;
  if (!outcome) return call;
  if (!outcome.ok) return { ...call, error: outcome.error };
  const { isError, error, content, pending } = outcome.output.result;
  if (isError) {
    const message = reply ? said(reply) : String(content);
    return { ...call, error: error ?? { code: "tool-error", message } };
  }
  if (!pending) return { ...call, content };
  const given = answered(log, id);
  return given === undefined ? call : { ...call, content: given };
}

/** Every call a log tells of, in the order asked for: by a model in a turn, or by a workflow in an intent. */
export function callsIn(log: readonly Event[]): Call[] {
  const made = madeIn(log);
  const blocks = blocksIn(log);
  const byModel = blocks
    .filter(({ block }) => block.type === "tool_call")
    .map(({ seq, block }): Asked => {
      const { id = "", name = "", arguments: input } = block;
      const { intentId } = made.findLast((one) => one.id === id) ?? {};
      return { seq, id, call: { tool: name, input }, intentId };
    });
  const known = new Set(byModel.map(({ id }) => id));
  return [...byModel, ...made.filter(({ id }) => !known.has(id))]
    .toSorted((a, b) => a.seq - b.seq)
    .map((one) =>
      ended(
        log,
        one,
        blocks.find(
          ({ block: b }) => b.type === "tool_result" && b.callId === one.id,
        )?.block,
      ),
    );
}
