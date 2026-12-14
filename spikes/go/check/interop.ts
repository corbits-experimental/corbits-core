// Level 5: the Go worker against the TypeScript hub over HTTP.
//
// Starts a hub in this process on the memory adapters, starts runs with the
// TypeScript client, has the Go worker (cmd/worker) claim and drive them
// through the hub's log store, lease and inbox routes, and reads each
// finished run back on the TypeScript side: its report, and every event
// through parseEvent and validateTransition.
//
//   bun spikes/go/check/interop.ts
//
// Each worker acts as the id its credential names, which the claim answers.
// The second run is a crash: one worker whose model never answers is
// killed with its call in flight, and another takes the run over once the
// first worker's lease runs out.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInboxMemory } from "../../../packages/adapters/inbox-memory/src/index.ts";
import { createLeaseMemory } from "../../../packages/adapters/lease-memory/src/index.ts";
import { createLogStoreMemory } from "../../../packages/adapters/log-store-memory/src/index.ts";
import { createHubClient } from "../../../packages/client/src/index.ts";
import { createHub } from "../../../packages/hub/src/index.ts";
import { type Event, runState, validateTransition } from "../../../packages/protocol/src/index.ts";

const spike = new URL("..", import.meta.url).pathname;
const built = mkdtempSync(join(tmpdir(), "intx-go-"));
const worker = join(built, "worker");
const build = Bun.spawnSync(["go", "build", "-o", worker, "./cmd/worker"], { cwd: spike, stderr: "inherit" });
if (build.exitCode !== 0) throw new Error("go build ./cmd/worker failed");

// Tokens minted for a hub that lives as long as this script, never printed.
// Each worker process has its own credential, so the lease keeps them apart.
const mint = (): string => randomBytes(32).toString("base64url");
const operatorToken = mint();
const executors = ["go-worker", "go-worker-a", "go-worker-b"].map((id) => ({ id, token: mint(), serves: ["weather"] }));
const tokenOf = (id: string): string => executors.find((e) => e.id === id)?.token ?? "";
await using hub = createHub({
  ports: { logStore: createLogStoreMemory(), lease: createLeaseMemory(), inbox: createInboxMemory() },
  tokens: { operator: [{ id: "tester", token: operatorToken }], executor: executors },
});
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => hub.fetch(req) });
const endpoint = `http://127.0.0.1:${server.port}`;
const client = createHubClient({ endpoint, token: operatorToken });

function spawnWorker(id: string, args: string[]) {
  return Bun.spawn([worker, "-hub", endpoint, ...args], {
    cwd: spike,
    env: { ...process.env, HUB_TOKEN: tokenOf(id) },
    stderr: "inherit",
  });
}

async function startWeather(runId: string): Promise<void> {
  await client.start("weather", {
    runId,
    trigger: { type: "message", payload: { text: "What is the weather in Paris?" } },
  });
}

async function waitFor(what: string, done: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await done()) return;
    await Bun.sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// Reads a finished run back: its report, and its log checked event by event.
async function readBack(runId: string): Promise<{ problems: string[]; events: Event[] }> {
  const problems: string[] = [];
  const report = await client.state(runId);
  const events = await client.events(runId);
  let state = runState.init();
  for (const event of events) {
    const verdict = validateTransition(state, event);
    if (!verdict.ok) problems.push(`seq ${event.seq} ${event.kind}: ${verdict.error.message}`);
    state = runState.reduce(state, event);
  }
  if (report.status !== "completed") problems.push(`report status ${report.status}`);
  if (report.reply !== "It is 18C and sunny in Paris.") problems.push(`reply ${JSON.stringify(report.reply)}`);
  const writers = [...new Set(events.map((e) => e.actor.executorId))];
  console.log(`${runId}: ${events.length} events by ${writers.join(", ")}; report ${report.status}, reply ${JSON.stringify(report.reply)}`);
  return { problems, events };
}

const failures: string[] = [];

// One worker drives a run to completion.
await startWeather("run-http-1");
const one = spawnWorker("go-worker", ["-runs", "1"]);
if ((await one.exited) !== 0) failures.push("worker exited non-zero");
failures.push(...(await readBack("run-http-1")).problems);

// A worker crashes with its call in flight; another recovers the run.
await startWeather("run-http-2");
const crashing = spawnWorker("go-worker-a", ["-model", "hang", "-lease-ttl", "1s"]);
await waitFor("the first worker's intent", async () =>
  (await client.events("run-http-2")).some((e) => e.kind === "intent.inference.complete"),
);
crashing.kill("SIGKILL");
await crashing.exited;
const second = spawnWorker("go-worker-b", ["-runs", "1"]);
if ((await second.exited) !== 0) failures.push("second worker exited non-zero");
const { problems, events } = await readBack("run-http-2");
failures.push(...problems);
const interrupted = events.find((e) => e.kind === "outcome.inference.complete");
const result = interrupted?.data as { result?: { ok: boolean; error?: { code?: string } } } | undefined;
if (interrupted?.actor.executorId !== "go-worker-b" || result?.result?.error?.code !== "interrupted") {
  failures.push(`the first outcome is not the second worker's interrupted one: ${JSON.stringify(interrupted)}`);
}

server.stop(true);
rmSync(built, { recursive: true, force: true });
console.log(failures.length === 0 ? "interop: ok" : `interop: FAILED\n  ${failures.join("\n  ")}`);
process.exit(failures.length === 0 ? 0 : 1);
