// What makes a node that runs what this package writes, for the package that
// has the hub and the worker (`@corbits-experimental/core-service`), and
// for nobody else.

export { reaching, speaking } from "./internal/app/failed.ts";
export { ms } from "./internal/app/json.ts";
export type { NodeOptions } from "./internal/app/node/options.ts";
export { nodeOf } from "./internal/app/node/serve.ts";
export { toConsole } from "./internal/app/node/warnings.ts";
export type { Door } from "./internal/app/run/door.ts";
export { runsOf } from "./internal/app/runs/runs.ts";
export { lowerStart } from "./internal/app/run/start.ts";
export { reachOf, versionsOf, type AnyDirector } from "./internal/app/typed.ts";
