// The whole public API of @corbits-experimental/core-client: a typed operator
// client for a hub's routes.

export {
  createHubClient,
  type HubClient,
  type FeedQuery,
  type HubClientOptions,
  type RunsQuery,
} from "./internal/client.ts";
export type {
  DeletedRuns,
  RemoveRunsQuery,
  ErasedRuns,
} from "./internal/remove-runs.ts";
export { HubError } from "./internal/hub-error.ts";
export type { Follow } from "./internal/observe.ts";
