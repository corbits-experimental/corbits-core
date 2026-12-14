import type { Turn } from "../shapes/content.ts";
import type { ToolDefinition } from "../shapes/inference.ts";
import { list, type Reducer } from "./projection.ts";

// Each turn keeps the seq that placed it so a later `turn.compacted` can name
// the range it replaces. Summary turns take the last seq of the range they
// stand for, which keeps the view in seq order and lets a later compaction
// that reaches into that range fold the summary in too.
export interface ConversationEntry {
  readonly seq: number;
  readonly turn: Turn;
}

export type ConversationView = readonly ConversationEntry[];

export const conversation: Reducer<ConversationView, ConversationEntry[]> = {
  init: () => [],
  copy: list,
  step: (cell, event) => {
    switch (event.kind) {
      case "turn.appended":
        cell.edit().push({ seq: event.seq, turn: event.data.turn });
        break;
      case "turn.compacted": {
        const { fromSeq, toSeq, summary } = event.data;
        const view = cell.view;
        const first = view.findIndex((entry) => entry.seq >= fromSeq);
        const at = first === -1 ? view.length : first;
        const outside = (entry: ConversationEntry): boolean =>
          entry.seq < fromSeq || entry.seq > toSeq;
        cell.set([
          ...view.slice(0, at).filter((entry) => outside(entry)),
          ...summary.map((turn) => ({ seq: toSeq, turn })),
          ...view.slice(at).filter((entry) => outside(entry)),
        ]);
        break;
      }
    }
  },
};

// What the latest ok `tools.list` offered, so a director reads it from the
// log rather than listing again; `null` until one answers.
export type ToolsView = readonly ToolDefinition[] | null;

export const tools: Reducer<ToolsView> = {
  init: () => null,
  copy: (view) => view,
  step: (cell, event) => {
    if (event.kind === "outcome.tools.list" && event.data.result.ok) {
      cell.set(event.data.result.output.tools);
    }
  },
};
