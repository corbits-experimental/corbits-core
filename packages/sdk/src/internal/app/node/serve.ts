import type { Tool as Handled } from "@corbits-experimental/core-adapter-kit";
import type {
  Director,
  ExecutorFactory,
} from "@corbits-experimental/core-protocol";
import type { AnyDirector } from "../typed.ts";
import { checksOf, type Checks } from "./checks.ts";
import { cyclesOf, laterStates, type Finding } from "./cycles.ts";
import { Definitions } from "./definitions.ts";
import { hearing, type Hearing } from "./hearing.ts";
import type { NodeOptions } from "./options.ts";
import { handledBy, portsOf, type NodePorts } from "./ports.ts";
import { once, toConsole } from "./warnings.ts";

export interface Node extends Pick<Hearing, "hear">, Omit<Checks, "listed"> {
  readonly definitions: Definitions;
  readonly ports: NodePorts;
  /** The code of a run's tools, for a port that runs them. */
  toolsOf(runId: string): readonly Handled[];
  isAtWork(): boolean;
  executorOver(lower: ExecutorFactory): Finding;
  readonly warn: (message: string) => void;
}

/** What is the same for a runtime and for a worker: each run is served with what its own definition holds. */
export function nodeOf(
  options: NodeOptions,
  given: readonly Handled[] = [],
  as: (d: AnyDirector) => Director = (d) => d,
): Node {
  const { uses = [] } = options;
  const { onWarning: warn = toConsole } = options;
  const { onDelta, hear } = hearing();
  const states = laterStates();
  const say = once(warn);
  const definitions = new Definitions(uses, states.stateOf, say);
  const cycles = cyclesOf({
    definitions,
    states,
    as,
    begin: (runId) => ({
      runId,
      given,
      models: new Map(),
      log: () => states.logOf(runId),
      warn: say,
    }),
  });
  const { check, listed, settleRules } = checksOf(
    definitions,
    options,
    given,
    warn,
  );
  for (const d of uses) check(d);
  return {
    definitions,
    hear,
    warn,
    check,
    settleRules,
    ports: portsOf(cycles.of, options, onDelta, listed),
    toolsOf: (runId) => handledBy(cycles.of(runId)),
    isAtWork: cycles.isAtWork,
    executorOver: cycles.over,
  };
}
