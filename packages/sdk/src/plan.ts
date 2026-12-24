// Experimental: a workflow of steps written in code, for one that has to be
// drawn or stored. Its words may still change. A workflow that only has to
// run is a `workflow` of the package itself.

export type { Plan } from "./internal/app/plan/types.ts";
export { plan, type Planned } from "./internal/app/plan/plan.ts";
export type { Maybe, Put, Ref, Whole } from "./internal/app/plan/ref.ts";
export { failureOf, gave, is, merged, or } from "./internal/app/plan/refs.ts";
