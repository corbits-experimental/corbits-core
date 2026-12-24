import type {
  Schedule,
  Tool as Handled,
} from "@corbits-experimental/core-adapter-kit";
import type {
  Clock,
  ExecutorFactory,
  IntegrityScheme,
  SpillOptions,
} from "@corbits-experimental/core-protocol";
import type { Stores } from "../../local/stores.ts";
import type { Duration } from "../json.ts";
import type { Adapters, NodeOptions } from "../node/options.ts";

export type { Adapters };
export interface RuntimeOptions<
  A extends Adapters = Adapters,
> extends NodeOptions<A> {
  /** Where runs are kept: in memory unless given, and then they end with the process. */
  readonly stores?: Stores;
  /** How long the runs of a killed process wait before another goes on with them; 30s unless given. */
  readonly lease?: Duration;
  /** For a program that runs alone on a file, one process after the other: it takes back at once what a killed one left under the same `executorId`. While another process has the file open, it takes nothing and tells `onWarning`. The stores have to be `sqlite(..)`, and so have those of whoever else opens the file. */
  readonly reclaim?: boolean;
  /** Tools of the runtime itself, made with `tool` or with `defineTool` of `core-adapter-kit`: they win over an agent's own of the same name. */
  readonly tools?: readonly Handled[];
  /** Keeps every value apart from the log, so that a run's content can be erased. */
  readonly erasable?: boolean;
  /** Which values leave the log for the blob store: those over 16 KiB unless given. */
  readonly spill?: SpillOptions;
  /** Each credential's value by its handle, for any agent. */
  readonly secrets?: Readonly<Record<string, string>>;
  /** Who holds the leases and appends; `local-<uuid>` unless given. */
  readonly executorId?: string;
  /** What makes the executor; the reference one, `createExecutor`, unless given. */
  readonly executor?: ExecutorFactory;
  /** The scheme each event is linked with as it is stored, and proven where the scheme signs; without it nothing is sealed. */
  readonly integrity?: IntegrityScheme;
  /** Stamps every event and says when a timer is due. */
  readonly clock?: Clock;
  /** How it waits, for the next timer or to try again a run that another executor holds: runs `fn` after `ms` and gives a cancel. `setTimeout` unless given; with `clock`, what a test drives time through. */
  readonly setTimer?: Schedule;
  /** Makes the ids of runs, events, inputs and forks: random ones unless given. */
  readonly ids?: () => string;
}
