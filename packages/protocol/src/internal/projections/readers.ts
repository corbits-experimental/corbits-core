import { childLink, type ChildTrigger } from "../shapes/child-link.ts";
import type { Event, EventKind } from "../events/schema.ts";
import type { GateView } from "./gates.ts";
import type { ChildrenView, ChildView } from "./children.ts";
import type { RunState } from "./run-state.ts";
import type { ContentBlock, ResultContent, Turn } from "../shapes/content.ts";
import type { GateAnswer } from "../shapes/gate.ts";
import type { SourceUsage, TokenUsage } from "../shapes/inference.ts";
import { jcs } from "../shapes/jcs.ts";
import { addUsage, record, ZERO } from "./usage.ts";

// Readers: what a person or a caller looks at, read off a
// run's state or events without decoding blocks by hand.

// The children in the order they were spawned: the view is keyed, and its
// keys carry no order.
export function spawnOrder(children: ChildrenView): ChildView[] {
  return Object.values(children).toSorted(
    (a, b) => a.spawnedSeq - b.spawnedSeq,
  );
}

type ResultBlock = Extract<ResultContent, readonly unknown[]>[number];

function isTurn(value: object): value is Turn {
  return "role" in value && "content" in value && Array.isArray(value.content);
}

// The words a person reads: text, plus refusals and safety blocks, which
// otherwise leave a turn that declined to answer looking empty. A string is
// itself and a structured result its JCS, which every language writes alike.
export function textOf(
  value: Turn | readonly ContentBlock[] | ResultContent,
): string {
  if (typeof value === "string") return value;
  const blocks: readonly (ContentBlock | ResultBlock)[] | undefined =
    Array.isArray(value)
      ? (value as readonly ContentBlock[])
      : isTurn(value)
        ? value.content
        : undefined;
  if (blocks === undefined) return jcs(value);
  return blocks
    .flatMap((block) => {
      if (block.type === "text") return [block.text];
      if (block.type === "refusal") return [block.reason];
      if (block.type === "safety_rating") return [block.blockReason];
      return [];
    })
    .join("\n")
    .trim();
}

// The text of the latest assistant turn, or undefined before the first.
export function lastReply(state: RunState): string | undefined {
  const entry = state.conversation.findLast(
    ({ turn }) => turn.role === "assistant",
  );
  return entry && textOf(entry.turn);
}

// One tool call's result as the model read it, with the name of the tool it
// called.
export interface ToolResultView {
  readonly callId: string;
  readonly name: string;
  readonly isError: boolean;
  readonly text: string;
  readonly content: readonly ResultBlock[];
}

// Every tool result in the conversation, in order.
export function toolResults(
  state: Pick<RunState, "conversation">,
): ToolResultView[] {
  const names = new Map<string, string>();
  const found: ToolResultView[] = [];
  for (const { turn } of state.conversation) {
    for (const block of turn.content) {
      if (block.type === "tool_call") names.set(block.id, block.name);
      if (block.type !== "tool_result") continue;
      found.push({
        callId: block.callId,
        name: names.get(block.callId) ?? "",
        isError: block.isError === true,
        text: textOf(block.content),
        content: block.content,
      });
    }
  }
  return found;
}

// One answered gate: what was asked, the answer (with `principal`, who
// answered) and when it was appended. The answer comes without its `sigs`:
// presence proves nothing, so a reader that checks them reads the
// `input.answer` event itself.
export interface AnsweredGate {
  readonly gate: GateView;
  readonly answer: Omit<GateAnswer, "sigs">;
  readonly answeredAt: string;
}

// Every gate answered in a log, in order. The `gates` view drops a gate once
// it clears; the log keeps who answered it.
export function answers(events: readonly Event[]): AnsweredGate[] {
  const opened = new Map<string, GateView>();
  const found: AnsweredGate[] = [];
  for (const event of events) {
    if (event.kind === "gate.opened") {
      opened.set(event.data.gateId, { ...event.data, openedAt: event.at });
    }
    if (event.kind !== "input.answer") continue;
    const gate = opened.get(event.data.gateId);
    if (gate === undefined) continue;
    const { sigs: _sigs, ...answer } = event.data.answer;
    found.push({ gate, answer, answeredAt: event.at });
  }
  return found;
}

// The events of one kind, typed as that kind: a `filter` on `kind` does not
// narrow the union.
export function ofKind<K extends EventKind>(
  events: readonly Event[],
  kind: K,
): Extract<Event, { kind: K }>[] {
  return events.filter(
    (event): event is Extract<Event, { kind: K }> => event.kind === kind,
  );
}

// What the run and its ended children spent, per source and model: its own
// `usage.bySource`, then what each ended child reported of its own tree
// (`input.childEnded`'s `end.usage`), the children in the order spawned. Children
// still running are not in it, and a child's own log is not read: sum a tree
// from its root's `treeUsage`, never over every run of it, which would count
// each child twice.
export function treeUsage(state: RunState): SourceUsage[] {
  const rows = [...state.usage.bySource];
  for (const child of spawnOrder(state.children)) {
    for (const row of child.usage ?? []) record(rows, row, row.usage);
  }
  return rows;
}

// Every token the run spent, all sources and models summed.
export function totalUsage(state: RunState): TokenUsage {
  return state.usage.bySource.reduce(
    (sum, row) => addUsage(sum, row.usage),
    ZERO,
  );
}

// The link a child run was started with, read from its `run.started`
// trigger; undefined for a run no parent started.
export function parentOf(state: RunState): ChildTrigger["payload"] | undefined {
  return childLink(state.status.trigger);
}
