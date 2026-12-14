// The whole public API of @corbits-experimental/core-worker (README.md): a worker, the process that
// runs an executor and claims its work from a hub.

export {
  createWorker,
  type Worker,
  type WorkerOptions,
} from "./internal/worker.ts";
