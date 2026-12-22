import type {
  InferenceSourceRef,
  SourceUsage,
  TokenUsage,
} from "../shapes/inference.ts";
import type { Event } from "../events/schema.ts";
import type { Reducer, Writable } from "./projection.ts";

// `bySource` sums `usage.recorded` per source and model, in the order each
// was first recorded, so a run can be priced per model; `totalUsage` is
// their sum, and a rollup over children is the node's to compute.
// `inferences` counts answered inference calls and `assistantTurns` the
// assistant turns appended; compaction never lowers either, so a director
// can budget on them. `attempts` counts the inference calls that failed
// since the last one that answered, so a director can bound its retries from
// the log. `resting` says the last turn appended is a reply that asked for
// no tool. `cycleTurns` counts the assistant turns of the current cycle, so
// a director can bound the turns spent on one answer (tool rounds and
// replies it sent back alike) without bounding a conversation: a cycle
// starts at the run's first answered inference, so turns a run carries in
// are not its own, and again at each outside input that finds the run
// `resting`, so a message joining a cycle under way continues it.
// Compaction lowers neither.
export interface UsageView {
  readonly bySource: readonly SourceUsage[];
  readonly last?: { usage: TokenUsage; source: InferenceSourceRef };
  readonly inferences: number;
  readonly attempts: number;
  readonly assistantTurns: number;
  readonly cycleTurns: number;
  readonly resting: boolean;
}

export type UsageDraft = Writable<UsageView> & {
  bySource: SourceUsage[];
};

export const ZERO: TokenUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  thinking: 0,
};

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    thinking: a.thinking + b.thinking,
  };
}

export function record(
  bySource: SourceUsage[],
  { sourceId, model }: InferenceSourceRef,
  used: TokenUsage,
): void {
  const at = bySource.findIndex(
    (row) => row.sourceId === sourceId && row.model === model,
  );
  const usage = addUsage(bySource[at]?.usage ?? ZERO, used);
  const row = { sourceId, ...(model === undefined ? {} : { model }), usage };
  if (at === -1) bySource.push(row);
  else bySource[at] = row;
}

// Only `usage.recorded` counts, so usage reported inside an inference
// outcome is not counted twice.
export const usage: Reducer<UsageView, UsageDraft> = {
  init: () => ({
    bySource: [],
    inferences: 0,
    attempts: 0,
    assistantTurns: 0,
    cycleTurns: 0,
    resting: false,
  }),
  copy: (view) => ({ ...view, bySource: [...view.bySource] }),
  step: (cell, event) => {
    switch (event.kind) {
      case "usage.recorded": {
        const { usage: used, source } = event.data;
        const view = cell.edit();
        record(view.bySource, source, used);
        view.last = { usage: used, source };
        break;
      }
      case "outcome.inference.complete": {
        const view = cell.edit();
        if (event.data.result.ok) {
          if (view.inferences === 0) view.cycleTurns = 0;
          view.inferences += 1;
          view.attempts = 0;
        } else {
          view.attempts += 1;
        }
        break;
      }
      case "turn.appended": {
        const { turn } = event.data;
        const view = cell.edit();
        const assistant = turn.role === "assistant";
        if (assistant) {
          view.assistantTurns += 1;
          view.cycleTurns += 1;
        }
        view.resting =
          assistant &&
          !turn.content.some((block) => block.type === "tool_call");
        break;
      }
      default:
        if (cell.view.resting && fromOutside(event)) {
          cell.edit().cycleTurns = 0;
        }
    }
  },
};

// The inputs from outside the run: every input but the answers, timers,
// child ends and cancels that answer what the run itself holds or started
// or that end it, and a refusal, which the run did not take. A child's end
// stays in the cycle, or a run that starts children without waiting and is
// woken by their ends would spend a fresh budget each time;
// so does a message from its tree, or two runs could answer each other for
// ever.
const OUTSIDE = /^input\.(?!answer$|timer$|childEnded$|cancel$|refused$)/u;

const fromOutside = (event: Event): boolean =>
  OUTSIDE.test(event.kind) &&
  !(
    event.kind === "input.message" && event.data.message.fromRunId !== undefined
  );
