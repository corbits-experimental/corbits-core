import {
  refValue,
  jcs,
  textOf,
  type Failure,
} from "@corbits-experimental/core-protocol";
import { isObject } from "./format.ts";

// What a step gave, or how it failed.
export type Gave =
  | { readonly ok: true; readonly value: unknown }
  | {
      readonly ok: false;
      readonly error: Failure;
      // A child that ended with some of its effects standing.
      readonly isCutOff?: boolean;
    };

export const give = (value: unknown): Gave => ({
  ok: true,
  value: value ?? null,
});
export const fail = (error: Failure): Gave => ({ ok: false, error });

type Result =
  | { readonly ok: true; readonly output: unknown }
  | { readonly ok: false; readonly error: Failure };

// What a step gets of what its port or its module answered.
export function ofOutcome(kind: string, result: Result): Gave {
  if (!result.ok) return fail(result.error);
  if (kind === "outcome.inference.complete") return ofTurn(result.output);
  if (kind === "outcome.tools.run") return ofTool(result.output);
  return give(result.output);
}

const DECLINED = new Set(["refusal", "safety_rating"]);

function ofTurn(output: unknown): Gave {
  const { turn } = output as { turn: Parameters<typeof textOf>[0] };
  const { content } = turn as { content: readonly { type: string }[] };
  const text = textOf(turn);
  return content.some(({ type }) => DECLINED.has(type))
    ? fail({ code: "refused", message: text })
    : give(text);
}

// An object a tool gives is data, though it may have the keys of a turn.
const said = (content: Parameters<typeof textOf>[0]): string =>
  isObject(content) ? jcs(content) : textOf(content);

function ofTool(output: unknown): Gave {
  const { result } = output as {
    result: {
      content: Parameters<typeof textOf>[0];
      isError?: boolean;
      error?: Failure;
      pending?: unknown;
    };
  };
  if (result.error !== undefined) return fail(result.error);
  if (result.isError === true) {
    return fail({ code: "tool-error", message: said(result.content) });
  }
  if (result.pending !== undefined) {
    const message = "a durable function asks a person at a gate, not in a tool";
    return fail({ code: "pending", message });
  }
  return give(result.content);
}

export function ofChild(end: {
  readonly status: string;
  readonly output?: { ref: string };
  readonly error?: Failure;
}): Gave {
  const { status, output, error } = end;
  if (status === "completed") return give(refValue(output));
  const code = `child-${status}`;
  // A cancel undoes nothing, and what is not undone still stands.
  const isCutOff = status === "cancelled" || error?.code === "not-undone";
  const message = `the child ${status}`;
  return { ok: false, error: error ?? { code, message }, isCutOff };
}
