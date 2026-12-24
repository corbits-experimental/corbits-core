import type { ToolResult } from "@corbits-experimental/core-protocol";
import { Content } from "./content.ts";
import { asFailure, Failed } from "./failed.ts";
import { json } from "./json.ts";
import { newWayFor } from "./old-answer.ts";
import { Pending } from "./pending.ts";
import { serving } from "./serving.ts";
import { wrapped } from "./wrapped.ts";

export type Answer = Omit<ToolResult, "callId">;

/** What a tool gave, as the log keeps it. */
export function answerOf(name: string, gave: unknown, isData: boolean): Answer {
  if (gave instanceof Pending) {
    return { content: "", pending: { request: json(gave.request) } };
  }
  if (gave instanceof Content) {
    return { content: gave.blocks as ToolResult["content"] };
  }
  const now = isData ? undefined : newWayFor(gave);
  if (now !== undefined) {
    serving()?.warn(
      `answer:${name}`,
      `tool ${name} gave what the model now reads as data, ${now}. If it is data, say so with the tool's output`,
    );
  }
  return { content: wrapped(json(gave)) as ToolResult["content"] };
}

/** What a tool threw, as the log keeps it. */
export const failedOf = (e: unknown): Answer => ({
  content: e instanceof Error ? e.message : String(e),
  isError: true,
  ...(e instanceof Failed ? { error: asFailure(e) } : {}),
});
