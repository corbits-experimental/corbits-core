import type { Matching } from "./expect.ts";
import type { Started, Testee } from "./row.ts";

// One row being played: the testee, the row's bindings and matcher, and
// its calls still pending, by name.
export interface Play {
  readonly testee: Testee;
  readonly m: Matching;
  readonly pending: Map<string, Started>;
}
