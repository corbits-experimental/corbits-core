// Level 5: the C++ worker against the TypeScript hub over HTTP.
//
//   bun spikes/cpp/check/interop.ts                 # builds the worker, then every case
//   bun spikes/cpp/check/interop.ts desktop-proof   # builds the worker, then the desktop proof alone
//
// Each case starts a hub in this process on the memory adapters, served on
// loopback, with executor credentials whose tokens are made here at random
// and never printed. The C++ worker (worker/, built with the dev preset)
// asks `/work/identity` for the executor id to act as, claims through
// `/work/claim`, and drives its runs through the hub's log store, lease and inbox routes.
//
// 1. One worker drives a run to completion; the TypeScript side reads its
//    report and checks every event with validateTransition.
// 2. A worker whose model never answers is killed with its call in flight,
//    and a worker of another credential takes the run over once the
//    first one's lease runs out.
// 3. A hub that spills every payload: the worker reads each spilled value
//    back from the run's blobs and drives the run to completion. Its log
//    moved to a hub without those blobs, the worker refuses the run whose
//    trigger it cannot read and writes nothing, rather than decide on the
//    empty value the stored event holds in its place.
// 4. Blob reads: a blob larger than the worker's buffer, read through
//    `blobs.get` range by range into that one buffer, comes back byte for
//    byte, every range on one connection; `blobs.stat` answers its size,
//    and a blob the run does not hold reads absent by both.
// 5. A spilled input: an input over the hub's spill threshold, pulled by
//    a worker, is appended as the hub stored it, once, its value in its
//    blob, and the run completes.
// 6. Timeouts and a kept connection: an idle worker's claims, held by the
//    hub four times as long as its receive timeout, are waited out and
//    the run they offer driven, all on one connection; against a server
//    that never answers, and one that stalls mid-body, a call fails as
//    timed out within the receive timeout, on one connection.
// 7. The desktop proof: a TypeScript worker runs a workflow whose step
//    starts a named child, { ref: "weather" } in pool "device". Only the C++
//    worker's credential lists that pool, so the child runs on it; the
//    TypeScript worker's credential serves every ref, holds a weather agent
//    of its own, and is never offered the child.
//
// Every process it starts is stopped before it exits, whatever failed.
import { randomBytes } from "node:crypto";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import { createInboxMemory } from "../../../packages/adapters/inbox-memory/src/index.ts";
import { createInferenceScripted } from "../../../packages/adapters/inference-scripted/src/index.ts";
import { createLeaseMemory } from "../../../packages/adapters/lease-memory/src/index.ts";
import { createLogStoreMemory } from "../../../packages/adapters/log-store-memory/src/index.ts";
import { createHubClient, type HubClient } from "../../../packages/client/src/index.ts";
import { createHub } from "../../../packages/hub/src/index.ts";
import { type Event, runState, validateTransition } from "../../../packages/protocol/src/index.ts";
import { defineAgent, defineWorkflow, run } from "../../../packages/sdk/src/index.ts";
import { createWorker } from "../../../packages/worker/src/index.ts";

const spike = new URL("..", import.meta.url).pathname;
const worker = join(spike, "build/dev/worker/corbits_worker");
const reply = "It is 18C and sunny in Paris.";

function sh(command: string[]): void {
  const done = Bun.spawnSync(command, { cwd: spike, stdout: "ignore", stderr: "inherit" });
  if (done.exitCode !== 0) throw new Error(`${command.join(" ")} exited ${String(done.exitCode)}`);
}
sh(["cmake", "--preset", "dev"]);
sh(["cmake", "--build", "--preset", "dev", "--target", "corbits_worker"]);

// A bearer token of 192 random bits, in the b64token charset.
const secret = (): string => randomBytes(24).toString("base64url");

const children = new Set<Bun.Subprocess>();

interface Served {
  readonly endpoint: string;
  readonly client: HubClient;
  // Every run id each credential's claims were answered with, by its id.
  readonly offered: Map<string, Set<string>>;
  stop(): Promise<void>;
}

// A hub on loopback, its operator token and one token per credential, and
// a record of what each credential's claims were offered.
type Stores = Pick<Parameters<typeof createHub>[0]["ports"], "logStore" | "lease" | "inbox">;

function serve(
  credentials: { id: string; serves: string[]; pools?: string[] }[],
  spill?: { over: number },
  stores: Stores = { logStore: createLogStoreMemory(), lease: createLeaseMemory(), inbox: createInboxMemory() },
): Served & { tokens: Map<string, string>; operator: string } {
  const tokens = new Map(credentials.map((c) => [c.id, secret()]));
  const operator = secret();
  const ids = new Map([...tokens].map(([id, token]) => [token, id]));
  const hub = createHub({
    // Each hub its own blob store, in memory.
    ports: { ...stores },
    tokens: {
      operator: [{ id: "tester", token: operator }],
      executor: credentials.map((c) => ({ ...c, token: tokens.get(c.id) ?? "" })),
    },
    ...(spill === undefined ? {} : { spill }),
  });
  const offered = new Map(credentials.map((c) => [c.id, new Set<string>()]));
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const caller = ids.get((request.headers.get("authorization") ?? "").replace(/^Bearer /u, ""));
      const path = new URL(request.url).pathname;
      const response = await hub.fetch(request);
      if (path === "/work/claim" && caller !== undefined && response.ok) {
        const { runIds } = (await response.clone().json()) as { runIds: string[] };
        for (const runId of runIds) offered.get(caller)?.add(runId);
      }
      return response;
    },
  });
  const endpoint = `http://127.0.0.1:${String(server.port)}`;
  return {
    endpoint,
    tokens,
    operator,
    offered,
    client: createHubClient({ endpoint, token: operator }),
    async stop() {
      await server.stop(true);
      await hub[Symbol.asyncDispose]();
    },
  };
}

function spawnWorker(
  served: Served & { tokens: Map<string, string> },
  credential: string,
  args: string[],
  stderr: "inherit" | "pipe" = "inherit",
) {
  const child = Bun.spawn([worker, "--hub", served.endpoint, ...args], {
    cwd: spike,
    env: { ...process.env, HUB_TOKEN: served.tokens.get(credential) ?? "" },
    stderr,
  });
  children.add(child);
  void child.exited.then(() => children.delete(child));
  return child;
}

// A loopback relay in front of `endpoint` that counts the connections made
// through it.
async function counting(endpoint: string): Promise<{ endpoint: string; connections(): number; stop(): Promise<void> }> {
  const target = new URL(endpoint);
  let connections = 0;
  const open = new Set<{ destroy(): void }>();
  const relay = createServer((client) => {
    connections += 1;
    const upstream = createConnection({ host: target.hostname, port: Number(target.port) });
    open.add(client).add(upstream);
    client.pipe(upstream).pipe(client);
    const close = (): void => {
      client.destroy();
      upstream.destroy();
    };
    client.on("error", close).on("close", close);
    upstream.on("error", close).on("close", close);
  });
  await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
  const address = relay.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    endpoint: `http://127.0.0.1:${String(port)}`,
    connections: () => connections,
    stop: () =>
      new Promise((resolve) => {
        for (const socket of open) socket.destroy();
        relay.close(() => resolve());
      }),
  };
}

async function waitFor(what: string, done: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (await done()) return;
    await Bun.sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// A run's events checked one by one, from the empty state.
function illegal(events: Event[]): string[] {
  const problems: string[] = [];
  let state = runState.init();
  for (const event of events) {
    const verdict = validateTransition(state, event);
    if (!verdict.ok) problems.push(`seq ${String(event.seq)} ${event.kind}: ${verdict.error.message}`);
    state = runState.reduce(state, event);
  }
  return problems;
}

// Reads a finished weather run back: its report, and its log checked event by event.
async function readBack(client: HubClient, runId: string): Promise<{ problems: string[]; events: Event[] }> {
  const report = await client.state(runId);
  const events = await client.events(runId);
  const problems = illegal(events);
  if (report.status !== "completed") problems.push(`report status ${report.status}`);
  if (report.reply !== reply) problems.push(`reply ${JSON.stringify(report.reply)}`);
  const writers = [...new Set(events.map((e) => e.actor.executorId))];
  console.log(`${runId}: ${String(events.length)} events by ${writers.join(", ")}; report ${report.status}`);
  return { problems, events };
}

async function startWeather(client: HubClient, runId: string): Promise<void> {
  await client.start("weather", {
    runId,
    trigger: { type: "message", payload: { text: "What is the weather in Paris?" } },
  });
}

async function workersAlone(): Promise<string[]> {
  const failures: string[] = [];
  const served = serve([
    { id: "cpp-worker", serves: ["weather"] },
    { id: "cpp-worker-a", serves: ["weather"] },
    { id: "cpp-worker-b", serves: ["weather"] },
  ]);
  try {
    await startWeather(served.client, "run-http-1");
    const one = spawnWorker(served, "cpp-worker", ["--runs", "1"]);
    if ((await one.exited) !== 0) failures.push("worker exited non-zero");
    const first = await readBack(served.client, "run-http-1");
    failures.push(...first.problems);
    if (first.events.slice(1).some((e) => e.actor.executorId !== "cpp-worker")) {
      failures.push("run-http-1 has an event the worker did not append as its credential's id");
    }

    await startWeather(served.client, "run-http-2");
    const crashing = spawnWorker(served, "cpp-worker-a", ["--model", "hang", "--lease-ttl", "1000"]);
    await waitFor("the first worker's intent", async () =>
      (await served.client.events("run-http-2")).some((e) => e.kind === "intent.inference.complete"),
    );
    crashing.kill("SIGKILL");
    await crashing.exited;
    const second = spawnWorker(served, "cpp-worker-b", ["--runs", "1"]);
    if ((await second.exited) !== 0) failures.push("second worker exited non-zero");
    const { problems, events } = await readBack(served.client, "run-http-2");
    failures.push(...problems);
    const interrupted = events.find((e) => e.kind === "outcome.inference.complete");
    const result = interrupted?.data as { result?: { ok: boolean; error?: { code?: string } } } | undefined;
    if (interrupted?.actor.executorId !== "cpp-worker-b" || result?.result?.error?.code !== "interrupted") {
      failures.push(`the first outcome is not the second worker's interrupted one: ${JSON.stringify(interrupted)}`);
    }

    // Given plain http off loopback, the worker refuses it before any request.
    const plain = spawnWorker(served, "cpp-worker", ["--hub", served.endpoint.replace("127.0.0.1", "192.168.0.1")]);
    if ((await plain.exited) !== 2) failures.push("a worker sent its token over plain http off loopback");
  } finally {
    await served.stop();
  }
  return failures;
}

async function spilled(): Promise<string[]> {
  const failures: string[] = [];
  const stores: Stores = { logStore: createLogStoreMemory(), lease: createLeaseMemory(), inbox: createInboxMemory() };
  const served = serve([{ id: "cpp-worker", serves: ["weather"] }], { over: 0 }, stores);
  // The same log, lease and inbox served without the blobs the first hub
  // spilled into: a log moved without its content.
  const moved = serve([{ id: "cpp-worker", serves: ["weather"] }], { over: 0 }, stores);
  try {
    await startWeather(served.client, "run-spilled");
    const reading = spawnWorker(served, "cpp-worker", ["--runs", "1"]);
    if ((await reading.exited) !== 0) failures.push("the worker given a spilled trigger exited non-zero");
    const read = await readBack(served.client, "run-spilled");
    failures.push(...read.problems);
    const stored = await served.client.events("run-spilled", { stored: true });
    const values = stored.flatMap((e) => (e.blobs ?? []).filter((b) => b.mediaType === undefined));
    if (values.length === 0) failures.push("the hub spilled nothing");
    console.log(`run-spilled: driven to its end, ${String(values.length)} of its values held in blobs`);

    await startWeather(served.client, "run-moved");
    const refusing = spawnWorker(moved, "cpp-worker", ["--runs", "1"], "pipe");
    const said = await new Response(refusing.stderr).text();
    if ((await refusing.exited) !== 0) failures.push("the worker given an unreadable trigger exited non-zero");
    const refusal = /run-moved returned refused at head 0: run run-moved names values its blob store does not hold: seq 1 \/trigger\/payload sha256-[0-9a-f]{64}$/mu;
    if (!refusal.test(said)) failures.push(`the worker did not refuse the moved run by its value: ${said.trim()}`);
    const events = await served.client.events("run-moved", { stored: true });
    if (events.length !== 1) failures.push(`the worker wrote to a run it could not read: ${String(events.length)} events`);
    console.log(`run-moved: refused, ${String(events.length)} event; ${said.trim().split("\n").at(-1) ?? ""}`);
  } finally {
    await served.stop();
    await moved.stop();
  }
  return failures;
}

async function blobReads(): Promise<string[]> {
  const failures: string[] = [];
  const served = serve([{ id: "cpp-reader", serves: ["weather"] }]);
  const relay = await counting(served.endpoint);
  const run = async (args: string[]) => {
    const child = spawnWorker({ ...served, endpoint: relay.endpoint }, "cpp-reader", args, "pipe");
    const [out, said, code] = await Promise.all([
      new Response(child.stdout).arrayBuffer(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { out: new Uint8Array(out), said: said.trim(), code };
  };
  try {
    await startWeather(served.client, "run-blobs");
    // 100 000 bytes: twenty-five ranges of the worker's 4096-byte buffer.
    const content = new Uint8Array(randomBytes(100_000));
    const put = await fetch(`${served.endpoint}/runs/run-blobs/blobs`, {
      method: "PUT",
      headers: { authorization: `Bearer ${served.operator}`, "content-type": "audio/wav" },
      body: content,
    });
    const { blob } = (await put.json()) as { blob: string };
    const read = await run(["--read-blob", "run-blobs", blob, "--buffer", "4096"]);
    const connections = relay.connections();
    if (read.code !== 0 || Buffer.compare(read.out, content) !== 0) {
      failures.push(`the blob read range by range is not the blob put (exit ${String(read.code)}): ${read.said}`);
    }
    if (!read.said.endsWith("100000 bytes in 25 ranges of at most 4096")) {
      failures.push(`the blob was not read in 25 ranges: ${read.said}`);
    }
    if (connections !== 1) failures.push(`25 ranges of one blob took ${String(connections)} connections, not one`);
    const stat = await run(["--stat-blob", "run-blobs", blob]);
    if (new TextDecoder().decode(stat.out).trim() !== "100000") failures.push(`blobs.stat answered ${stat.said}`);
    const none = `sha256-${"0".repeat(64)}`;
    const absentStat = await run(["--stat-blob", "run-blobs", none]);
    if (new TextDecoder().decode(absentStat.out).trim() !== "absent") {
      failures.push("blobs.stat of a blob the run does not hold did not answer absent");
    }
    const absent = await run(["--read-blob", "run-blobs", none]);
    if (absent.code !== 3 || !absent.said.includes("absent")) {
      failures.push(`a read of a blob the run does not hold was not absent: ${absent.said}`);
    }
    console.log(
      `run-blobs: ${read.said} on ${String(connections)} connection; stat ${new TextDecoder().decode(stat.out).trim()}; absent read exit ${String(absent.code)}`,
    );
  } finally {
    await relay.stop();
    await served.stop();
  }
  return failures;
}

async function spilledInput(): Promise<string[]> {
  const failures: string[] = [];
  const served = serve([
    { id: "cpp-worker-a", serves: ["weather"] },
    { id: "cpp-worker-b", serves: ["weather"] },
  ]);
  try {
    await startWeather(served.client, "run-input");
    // Over the hub's default threshold of 16 384 bytes, so the hub queues
    // it spilled.
    const note = "Bring an umbrella. ".repeat(1_000);
    await served.client.send("run-input", note);
    // The first worker's model never answers: with its call in flight it
    // pulls the input and takes it, and is then killed.
    const taking = spawnWorker(served, "cpp-worker-a", ["--model", "hang", "--lease-ttl", "1000"]);
    await waitFor("the worker to take the input", async () =>
      (await served.client.events("run-input")).some((e) => e.kind === "input.message"),
    ).catch((error: unknown) => failures.push(error instanceof Error ? error.message : String(error)));
    taking.kill("SIGKILL");
    await taking.exited;
    const finishing = spawnWorker(served, "cpp-worker-b", ["--runs", "1"]);
    if ((await finishing.exited) !== 0) failures.push("the second worker exited non-zero");
    const { problems } = await readBack(served.client, "run-input");
    failures.push(...problems);
    const stored = (await served.client.events("run-input", { stored: true })).filter((e) => e.kind === "input.message");
    const read = (await served.client.events("run-input")).find((e) => e.kind === "input.message");
    const spilledValue = stored[0]?.blobs?.some((b) => b.path === "/message/content" && b.mediaType === undefined);
    if (stored.length !== 1 || spilledValue !== true) {
      failures.push(`the input is not stored spilled once: ${JSON.stringify(stored.map((e) => e.blobs))}`);
    }
    if ((read?.data as { message?: { content?: string } } | undefined)?.message?.content !== note) {
      failures.push("the input read back is not the note sent");
    }
    console.log(`run-input: ${String(note.length)} bytes of input taken by cpp-worker-a, stored spilled ${String(stored.length)} time`);
  } finally {
    await served.stop();
  }
  return failures;
}

// A loopback server that reads requests and answers each with `reply`'s
// bytes, or with nothing when it gives none; it counts its connections.
async function rawServer(reply: () => string | undefined): Promise<{ endpoint: string; connections(): number; stop(): Promise<void> }> {
  let connections = 0;
  const open = new Set<{ destroy(): void }>();
  const server = createServer((socket) => {
    connections += 1;
    open.add(socket);
    socket.on("data", () => {
      const bytes = reply();
      if (bytes !== undefined) socket.write(bytes);
    });
    socket.on("error", () => socket.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    endpoint: `http://127.0.0.1:${String(port)}`,
    connections: () => connections,
    stop: () =>
      new Promise((resolve) => {
        for (const socket of open) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

async function connections(): Promise<string[]> {
  const failures: string[] = [];
  const served = serve([{ id: "cpp-worker", serves: ["weather"] }]);
  const relay = await counting(served.endpoint);
  try {
    // Idle, the worker's claims are held 2 s, four times its receive
    // timeout; it waits them out, then drives the run they offer, every call
    // on the one connection the held claims kept.
    const idle = spawnWorker({ ...served, endpoint: relay.endpoint }, "cpp-worker", [
      "--wait",
      "2000",
      "--receive-timeout",
      "500",
      "--runs",
      "1",
    ]);
    await Bun.sleep(2600);
    await startWeather(served.client, "run-held");
    if ((await idle.exited) !== 0) failures.push("the worker whose claims were held past its receive timeout exited non-zero");
    const { problems } = await readBack(served.client, "run-held");
    failures.push(...problems);
    if (relay.connections() !== 1) failures.push(`held claims and a run took ${String(relay.connections())} connections, not one`);
    console.log(`run-held: claims held 2 s past a 500 ms receive timeout, the run driven, on ${String(relay.connections())} connection`);
  } finally {
    await relay.stop();
    await served.stop();
  }

  // A server that never answers, and one that stalls in a body: either
  // way the call fails within the receive timeout, once, on one connection.
  const cases = [
    { what: "a server that never answers", reply: () => undefined },
    { what: "an answer that stalls mid-body", reply: () => "HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n0123456789" },
  ];
  for (const { what, reply } of cases) {
    const server = await rawServer(reply);
    try {
      const began = performance.now();
      const child = Bun.spawn([worker, "--hub", server.endpoint, "--receive-timeout", "300", "--stat-blob", "run", "blob"], {
        cwd: spike,
        env: { ...process.env, HUB_TOKEN: secret() },
        stdout: "ignore",
        stderr: "pipe",
      });
      children.add(child);
      const [said, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
      children.delete(child);
      const took = performance.now() - began;
      if (code !== 1 || !said.includes("timed out") || took > 3000 || server.connections() !== 1) {
        failures.push(`${what}: exit ${String(code)} after ${took.toFixed(0)} ms on ${String(server.connections())} connections: ${said.trim()}`);
      }
      console.log(`${what}: ${said.trim()} (${took.toFixed(0)} ms)`);
    } finally {
      await server.stop();
    }
  }
  return failures;
}

async function desktopProof(): Promise<string[]> {
  const failures: string[] = [];
  const served = serve([
    { id: "cpp-device", serves: ["weather"], pools: ["device"] },
    { id: "ts-main", serves: ["*"] },
  ]);
  try {
    const relay = defineWorkflow({
      id: "relay",
      steps: { forecast: run({ ref: "weather" }, { pool: "device" }) },
    });
    // The TypeScript worker could run a weather child itself: only the pool keeps it off.
    const weather = defineAgent({ id: "weather", systemPrompt: "Say the weather." });
    await using _tsWorker = createWorker({
      endpoint: served.endpoint,
      token: served.tokens.get("ts-main") ?? "",
      directors: [relay, weather],
      ports: { inference: createInferenceScripted({ script: ["The TypeScript worker ran it."] }) },
      backoffMs: 50,
    });
    const device = spawnWorker(served, "cpp-device", ["--serves", "weather", "--runs", "1"]);

    const relayed = await served.client.run(relay, { input: "Paris", signal: AbortSignal.timeout(30_000) });
    if ((await device.exited) !== 0) failures.push("the C++ worker exited non-zero");
    const [child] = Object.values(relayed.state.children);
    if (child === undefined) return [...failures, "the workflow started no child"];
    const childEvents = await served.client.events(child.childRunId);
    const parentEvents = await served.client.events(relayed.runId);
    failures.push(...illegal(childEvents).map((p) => `child ${p}`), ...illegal(parentEvents).map((p) => `parent ${p}`));

    const started = childEvents[0];
    const startedData = started?.data as { pool?: string; directorRef?: string } | undefined;
    if (started?.kind !== "run.started" || startedData?.pool !== "device" || startedData.directorRef !== "weather") {
      failures.push(`the child did not start as weather in pool device: ${JSON.stringify(started)}`);
    }
    const writers = new Set(childEvents.slice(1).map((e) => e.actor.executorId));
    if (writers.size !== 1 || !writers.has("cpp-device")) {
      failures.push(`the child's events after run.started are by ${[...writers].join(", ")}, not cpp-device alone`);
    }
    if (child.pool !== "device") failures.push(`the parent's children view holds pool ${String(child.pool)}`);
    if (relayed.status !== "completed") failures.push(`the workflow is ${relayed.status}`);
    if (JSON.stringify(relayed.output) !== JSON.stringify({ forecast: reply })) {
      failures.push(`the workflow's output is ${JSON.stringify(relayed.output)}`);
    }
    const parentWriters = new Set(parentEvents.slice(1).map((e) => e.actor.executorId));
    if (parentWriters.size !== 1 || !parentWriters.has("ts-main")) {
      failures.push(`the workflow's events are by ${[...parentWriters].join(", ")}, not ts-main alone`);
    }
    if (served.offered.get("ts-main")?.has(child.childRunId) !== false) {
      failures.push("the TypeScript worker's credential, which lists no pool, was offered the child");
    }
    if (served.offered.get("cpp-device")?.has(child.childRunId) !== true) {
      failures.push("the C++ worker's credential was never offered the child");
    }
    console.log(
      `desktop proof: ${relayed.runId} on ts-main started ${child.childRunId} in pool ${String(child.pool)}; ` +
        `its ${String(childEvents.length - 1)} events after run.started by ${[...writers].join(", ")}; ` +
        `ts-main offered ${String(served.offered.get("ts-main")?.size)} runs, none of them the child; ` +
        `output ${JSON.stringify(relayed.output)}`,
    );
  } finally {
    await served.stop();
  }
  return failures;
}

const failures: string[] = [];
try {
  if (process.argv[2] !== "desktop-proof") {
    failures.push(...(await workersAlone()));
    failures.push(...(await spilled()));
    failures.push(...(await blobReads()));
    failures.push(...(await spilledInput()));
    failures.push(...(await connections()));
  }
  failures.push(...(await desktopProof()));
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
} finally {
  for (const child of children) child.kill("SIGKILL");
  await Promise.all([...children].map((child) => child.exited));
}
console.log(failures.length === 0 ? "interop: ok" : `interop: FAILED\n  ${failures.join("\n  ")}`);
process.exit(failures.length === 0 ? 0 : 1);
