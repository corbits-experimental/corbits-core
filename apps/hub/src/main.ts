// Serves the hub: `bun src/main.ts`, configured by environment variables
// (README.md).

import { createHubApp } from "./index.ts";

// Long-polling pulls wait up to 30 s and event streams sit idle between
// events; Bun's default idle timeout (10 s) would cut both.
const IDLE_TIMEOUT_S = 60;

await using hub = await createHubApp(process.env);
const server = Bun.serve({
  port: Number(process.env["PORT"] ?? 8080),
  idleTimeout: IDLE_TIMEOUT_S,
  fetch: (req) => hub.fetch(req),
});
console.log(`hub listening on ${server.url.origin}`);

// The hub and its stores close when `hub` leaves scope, after the server
// has stopped.
const { promise: stopped, resolve } = Promise.withResolvers<void>();
process.once("SIGTERM", resolve);
await stopped;
await server.stop();
