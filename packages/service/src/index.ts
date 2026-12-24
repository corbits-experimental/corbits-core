// A hub and its workers, for a program that runs in more than one process.

export {
  connect,
  type Connected,
  type ConnectOptions,
} from "./internal/connect.ts";
export { hub, type Hub, type ServeOptions } from "./internal/hub.ts";
export {
  worker,
  type Working,
  type WorkOptions,
} from "./internal/worker/worker.ts";
