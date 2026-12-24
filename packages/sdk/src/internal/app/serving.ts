import { AsyncLocalStorage } from "node:async_hooks";
import type { Tool as Handled } from "@corbits-experimental/core-adapter-kit";
import type { Event, PortContext } from "@corbits-experimental/core-protocol";
import type { AnyDirector } from "./typed.ts";
import type { ModelRef } from "./model.ts";

/** The reason to ask a person before this call, where there is one. */
export type Asks = (
  input: unknown,
  context: PortContext,
) => Promise<string | undefined>;
/** A tool as whoever runs it holds it: with code, or by its name alone. */
type Held = Partial<Handled & { readonly asks: Asks | undefined }>;
/** One cycle of one run: from when a node takes the run up until it rests. What belongs to the run's own definition is found here, so no other run can meet it and nothing of it is kept once the cycle is over. */
export interface Serving {
  readonly runId: string;
  /** The very definition the run is of, once it is resolved. */
  definition?: AnyDirector | undefined;
  /** The models its agents asked for in this cycle, by the name of their source. */
  readonly models: Map<string, ModelRef>;
  /** The tools given to the node beside those a definition carries. */
  readonly given: readonly Held[];
  /** The run's log as it is now. */
  log(): Promise<readonly Event[]>;
  /** Says something once for each `key`. */
  warn(key: string, message: string): void;
}

const cycles = new AsyncLocalStorage<Serving>();

/** The cycle this code runs in; undefined where no node of this package runs it. */
export const serving = (): Serving | undefined => cycles.getStore();
export const serve = <T>(cycle: Serving, work: () => T): T =>
  cycles.run(cycle, work);

/** The tools a run may call: those given to its node, then those of its own definition. */
export const toolsOf = ({ given, definition }: Serving): readonly Held[] => [
  ...given,
  ...((definition?.tools ?? []) as readonly Held[]),
];
