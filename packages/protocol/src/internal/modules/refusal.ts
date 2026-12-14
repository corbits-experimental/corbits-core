import type { Director } from "../director.ts";
import type { RunState } from "../projections/run-state.ts";
import type { Failure } from "../shapes/misc.ts";
import type { Module } from "./module.ts";
import { slotsOf } from "./slots.ts";

// Why an executor or a node will not serve a director's modules
//: an adapter missing, or a version the run
// declares that the module does not read.

function adapterProblem(module: Module, ports: object): string | undefined {
  const ops = Object.keys(module.ops);
  if (ops.length === 0) return undefined;
  const adapter = (ports as Record<string, unknown>)[module.name];
  if (typeof adapter !== "object" || adapter === null) {
    return `no "${module.name}" adapter was given`;
  }
  const missing = ops.find(
    (op) => typeof (adapter as Record<string, unknown>)[op] !== "function",
  );
  return missing === undefined
    ? undefined
    : `the "${module.name}" adapter has no ${missing} op`;
}

// Why the director's module does not read the run `state` holds, folded
// with the director's modules: a version the log declares that the module
// neither is nor `reads`.
function versionProblem(
  director: Director,
  module: Module,
  state: RunState,
): Failure | undefined {
  const unread = slotsOf(state)?.[module.name]?.unread;
  if (unread === undefined) return undefined;
  const { name, version, reads = [] } = module;
  const read = [...reads, version].join(", ");
  const carries = `director "${director.ref}" carries ${name}@${String(version)}, which reads ${read}`;
  const hint =
    unread < version ? `; add reads: [${String(unread)}] to ${name}` : "";
  const message = `${carries}, and the run was written under ${name}@${String(unread)}${hint}`;
  return { code: "module-version", message };
}

// Why `ports` cannot serve the director's modules, or undefined: the first
// module with ops whose adapter is missing, or lacks one of them. Given the
// run's state folded with them, also the first module that does not read a
// version the run declares.
export function moduleRefusal(
  director: Director,
  ports: object,
  state?: RunState,
): Failure | undefined {
  for (const module of director.modules ?? []) {
    const unread = state && versionProblem(director, module, state);
    if (unread) return unread;
    const reason = adapterProblem(module, ports);
    if (reason === undefined) continue;
    const { name, version } = module;
    const uses = `director "${director.ref}" uses ${name}@${String(version)}`;
    return { code: "unserved-module", message: `${uses}, and ${reason}` };
  }
  return undefined;
}

// The first refusal among `roots` and every director they reach through
// `Director.directors`: what a node that serves them all checks when it is
// built, so a missing adapter is a mistake at construction, not mid-run.
export function unservedModule(
  roots: readonly Director[],
  ports: object,
): Failure | undefined {
  const seen = new Set<Director>();
  const queue = [...roots];
  for (let director = queue.shift(); director; director = queue.shift()) {
    if (seen.has(director)) continue;
    seen.add(director);
    const refusal = moduleRefusal(director, ports);
    if (refusal) return refusal;
    queue.push(...(director.directors ?? []));
  }
  return undefined;
}
