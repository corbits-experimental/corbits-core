import {
  textOf,
  type ConversationEntry,
  type DecisionData,
  type IntentEvent,
  type PortResult,
  type RecordedOutput,
  type Turn,
} from "@corbits-experimental/core-protocol";
import type { Draft } from "../decision/draft.ts";
import { shownTurn, unpaired } from "./conversation.ts";
import { request, usageOf } from "./request.ts";
import type { Agent } from "./spec.ts";

const COMPACTION_PROMPT =
  "Summarize the conversation so far for your own later use. Keep every fact, decision, open question and tool result the rest of the task depends on. Reply with the summary only.";
const COMPACTION_REQUEST = "Summarize the conversation above.";
const SUMMARY_PREAMBLE = "Summary of the conversation so far:\n";
// The default compactor's name, recorded on `turn.compacted`.
const COMPACTOR = "summary";

// A reason is one name segment, since a summary's intent id carries it.
const SEGMENT = "[a-z0-9-]+";
const REASON = new RegExp(`^${SEGMENT}$`, "u");
const REASON_MAX = 64;

// Ids are unique by the head they were minted at. A summary's also carries
// what it summarizes and why, so its outcome says what to compact without
// any memory in the director.
const SUMMARY = new RegExp(`^summary-\\d+-(\\d+)-(${SEGMENT})$`, "u");

// The reasons the agent compacts for on its own; `before` names any other.
export const THRESHOLD = "threshold";
export const OVERFLOW = "context-overflow";
const RESERVED: ReadonlySet<string> = new Set([THRESHOLD, OVERFLOW]);

// Why a reason `before` gave cannot name a compaction, if it cannot.
export function reasonRefused(reason: string): string | undefined {
  if (!REASON.test(reason) || reason.length > REASON_MAX) {
    return `a reason is one name segment, lowercase letters, digits and -, at most ${String(REASON_MAX)} characters`;
  }
  return RESERVED.has(reason)
    ? `${reason} is reserved for the compactions the agent makes on its own`
    : undefined;
}

export function summaryOf(intentId: string): RegExpExecArray | null {
  return SUMMARY.exec(intentId);
}

const answered = (entry: ConversationEntry): string[] =>
  entry.turn.content.flatMap((block) =>
    block.type === "tool_result" ? [block.callId] : [],
  );

const calls = (entry: ConversationEntry): string[] =>
  entry.turn.content.flatMap((block) =>
    block.type === "tool_call" ? [block.id] : [],
  );

// The turns a compaction replaces, a prefix of the conversation. The latest
// plain user message stays out so the model still answers it after
// compaction, as do the last `keep` turns, and a tool result is never
// parted from the call it answers: the cut moves back to the turn of the
// earliest call a kept result answers, which a user turn may stand between
// (a message that joined while the calls ran). Nor does the cut fall inside
// an earlier summary's turns: they share one seq, and a compaction names its
// range by seq, so replacing part of them would drop the rest.
function compactable(
  entries: readonly ConversationEntry[],
  keep: number,
): ConversationEntry[] {
  const last = entries.at(-1);
  const keepLast = last?.turn.role === "user" && answered(last).length === 0;
  let cut = groupStart(
    entries,
    Math.max(0, entries.length - Math.max(keep, keepLast ? 1 : 0)),
  );
  for (;;) {
    const kept = new Set(entries.slice(cut).flatMap((e) => answered(e)));
    const owner = entries
      .slice(0, cut)
      .findIndex((entry) => calls(entry).some((id) => kept.has(id)));
    if (owner === -1) return entries.slice(0, cut);
    cut = groupStart(entries, owner);
  }
}

// The first index of the turns sharing the seq at `cut`.
function groupStart(
  entries: readonly ConversationEntry[],
  cut: number,
): number {
  let start = cut;
  while (
    start > 0 &&
    start < entries.length &&
    entries[start - 1]?.seq === entries[start]?.seq
  ) {
    start -= 1;
  }
  return start;
}

function compacted(
  agent: Agent,
  d: Draft,
  toSeq: number,
  reason: string,
  summary: readonly Turn[],
): void {
  const data: DecisionData<"turn.compacted"> = {
    fromSeq: d.state.conversation[0]?.seq ?? toSeq,
    toSeq,
    summary: [...summary],
    compactor: agent.compactor?.name ?? COMPACTOR,
    reason,
  };
  d.append({ kind: "turn.compacted", data });
}

// "asked": a summary is asked of the model; "compacted": a pure compactor
// replaced the range at once; "none": nothing could be compacted; "failed":
// the compactor's turns failed the run.
export function compact(
  agent: Agent,
  d: Draft,
  reason: string,
): "asked" | "compacted" | "none" | "failed" {
  const compactor = agent.compactor;
  const range = compactable(d.state.conversation, compactor?.keep ?? 0);
  const toSeq = range.at(-1)?.seq;
  if (toSeq === undefined) return "none";
  if (compactor && "summarize" in compactor) {
    const made = compactor.summarize(range.map((entry) => entry.turn));
    if (typeof made === "string") {
      compacted(agent, d, toSeq, reason, [shownTurn(made, d.at)]);
      return "compacted";
    }
    // Only the returned turns are read, since the range they replace is gone
    // from the conversation and no kept result answers a call in it
    // (`compactable`).
    const wrong = unpaired(made);
    if (wrong !== undefined) {
      d.fail({
        message: `agent ${agent.id}: compactor ${compactor.name} returned turns that do not pair calls with results: ${wrong}`,
        code: "compactor-unpaired",
      });
      return "failed";
    }
    compacted(agent, d, toSeq, reason, made);
    return "compacted";
  }
  const id = `summary-${String(d.head)}-${String(toSeq)}-${reason}`;
  request(agent, d, id, {
    conversation: range.length,
    turns: [shownTurn(COMPACTION_REQUEST, d.at)],
    tools: [],
    systemPrompt: compactor?.prompt ?? COMPACTION_PROMPT,
    ...(compactor?.source ? { source: compactor.source } : {}),
  });
  return "asked";
}

// A summary's outcome: false when it failed and failed the run.
export function summarized(
  agent: Agent,
  d: Draft,
  [, toSeq, reason]: RegExpExecArray,
  intent: IntentEvent<"inference", "complete">,
  result: PortResult<RecordedOutput<"inference", "complete">>,
): boolean {
  if (!result.ok) {
    d.fail({
      ...result.error,
      message: `agent ${agent.id} could not summarize its conversation to compact it: ${result.error.message}`,
    });
    return false;
  }
  const text = `${SUMMARY_PREAMBLE}${textOf(result.output.turn)}`;
  compacted(agent, d, Number(toSeq), reason ?? "", [shownTurn(text, d.at)]);
  // The summary is paid for like any reply, so the budget counts it.
  d.append(usageOf(intent, result.output));
  return true;
}
