import { goldenLogs, readJsonl } from "./golden.ts";

// The state `runState` folds after each event of each golden log, as JSON: `bun run conformance` writes states/<log>.jsonl from the
// reference, and a test fails while one is stale.

const STATES = new URL("states/", import.meta.url);

// The state after one event of a golden log, as JSON.
export interface GoldenState {
  readonly seq: number;
  readonly state: unknown;
}

// Log name to the state after each of its events, in seq order.
export const goldenStates: Readonly<Record<string, readonly GoldenState[]>> =
  Object.fromEntries(
    Object.keys(goldenLogs).map((name) => [
      name,
      readJsonl(new URL(`${name}.jsonl`, STATES)) as GoldenState[],
    ]),
  );

// Log name to the `runState` fold of the whole log, as JSON.
export const goldenExpected: Readonly<Record<string, unknown>> =
  Object.fromEntries(
    Object.entries(goldenStates).map(([name, states]) => [
      name,
      states.at(-1)?.state,
    ]),
  );
