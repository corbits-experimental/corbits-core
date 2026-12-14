// What each kind of event changes in a run's state, from the fixtures: the
// rows the generated spec's kinds table (spec: view.kinds.table) is checked
// against.

import { eventsOf, type TransitionGiven } from "../src/conformance/fixtures.ts";
import { goldenLogs } from "../src/conformance/golden.ts";
import { readVectors } from "../src/conformance/vectors.ts";
import { DECISIONS } from "../src/internal/events/decisions.ts";
import { INPUTS } from "../src/internal/events/inputs.ts";
import { PORT_OP_SCHEMAS } from "../src/internal/events/port-ops.ts";
import type { Event } from "../src/internal/events/schema.ts";
import { classifyKind } from "../src/internal/modules/kinds.ts";
import { runState } from "../src/internal/projections/run-state.ts";

const asJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

const code = (text: string): string => `\`${text}\``;

// The kernel's kinds in the order the protocol gives them, then a row per
// class of module kind.
const MODULE_ROWS = {
  decision: "`<module>:<name>`",
  intent: "`intent.<module>:<op>`",
  outcome: "`outcome.<module>:<op>`",
  input: "`input.<module>:<name>`",
} as const;

function rowOf(kind: string): string {
  const of = classifyKind(kind);
  return of.type === "module" ? MODULE_ROWS[of.class] : code(kind);
}

// Every event the fixtures hold, in the sequences that give it its state.
function fixtureSequences(): (readonly Event[])[] {
  return [
    ...Object.values(goldenLogs),
    ...readVectors<TransitionGiven, unknown>("transitions/accepted.jsonl").map(
      (row) => eventsOf(row.name, row.given),
    ),
  ];
}

// Row to the state keys (`head` aside) some fixture event of it changes.
export function changedViews(): Map<string, Set<string>> {
  const changed = new Map<string, Set<string>>();
  for (const events of fixtureSequences()) {
    let state = runState.init();
    for (const event of events) {
      const before = asJson(state) as Record<string, unknown>;
      state = runState.fold([event], state);
      const after = asJson(state) as Record<string, unknown>;
      const row = rowOf(event.kind);
      const views = changed.get(row) ?? new Set<string>();
      for (const key of Object.keys(after)) {
        if (key === "head") continue;
        if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
          views.add(key);
        }
      }
      changed.set(row, views);
    }
  }
  return changed;
}

export function tableRows(): string[] {
  return [
    ...Object.keys(DECISIONS),
    ...Object.keys(INPUTS),
    ...Object.entries(PORT_OP_SCHEMAS).flatMap(([port, ops]) =>
      Object.keys(ops).flatMap((op) => [
        `intent.${port}.${op}`,
        `outcome.${port}.${op}`,
      ]),
    ),
  ]
    .map((kind) => code(kind))
    .concat(Object.values(MODULE_ROWS));
}
