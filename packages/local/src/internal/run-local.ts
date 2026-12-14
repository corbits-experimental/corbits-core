import {
  triggerOf,
  type Event,
  type Director,
  type RunInput,
  type RunReport,
  type StartOptions,
} from "@corbits-experimental/core-protocol";
import type { LocalRuntimeOptions } from "./assemble.ts";
import type { LocalPorts } from "./ports.ts";
import { createLocalRuntime } from "./runtime.ts";

// A run's own directors are all `runLocal` needs; a runtime that resumes
// runs started elsewhere is told of others.
export type RunLocalOptions<
  P extends Partial<LocalPorts> = Partial<LocalPorts>,
> = Omit<LocalRuntimeOptions<P>, "directors"> &
  RunInput &
  Pick<StartOptions, "principal" | "labels">;

// What `runtime.run` resolves, and the run's log.
export type RunLocalResult = RunReport & { readonly events: readonly Event[] };

// One run on a runtime of its own, driven until it ends or waits on a
// caller; drive a run that waits with `createLocalRuntime` instead.
export async function runLocal<
  const P extends Partial<LocalPorts> = Partial<LocalPorts>,
>(
  director: Director,
  options: RunLocalOptions<P> = {},
): Promise<RunLocalResult> {
  await using runtime = createLocalRuntime<P>(options);
  const { principal, labels } = options;
  const ran = await runtime.run(director, {
    trigger: triggerOf(options),
    ...(principal === undefined ? {} : { principal }),
    ...(labels === undefined ? {} : { labels }),
  });
  return { ...ran, events: await runtime.events(ran.runId) };
}
