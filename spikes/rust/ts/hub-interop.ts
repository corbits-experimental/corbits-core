// Level 5: the TypeScript hub, in this process on memory adapters, served
// over HTTP; the Rust worker claims and executes its run as the executor
// its credential names; the TypeScript side reads the finished run back and
// checks every event with the reference. Prints one JSON line and exits
// non-zero on any disagreement. The tokens are made for this run alone and
// never printed.
//
//   bun ts/hub-interop.ts

import { createLeaseMemory } from "../../../packages/adapters/lease-memory/src/index.ts";
import { createInboxMemory } from "../../../packages/adapters/inbox-memory/src/index.ts";
import { createLogStoreMemory } from "../../../packages/adapters/log-store-memory/src/index.ts";
import { createHubClient } from "../../../packages/client/src/index.ts";
import { createHub } from "../../../packages/hub/src/index.ts";
import {
  parseEvent,
  runState,
  validateTransition,
} from "../../../packages/protocol/src/index.ts";

const spike = new URL("..", import.meta.url).pathname;
const build = Bun.spawnSync(["cargo", "build", "-q", "--bin", "worker"], {
  cwd: spike,
  stderr: "inherit",
});
if (build.exitCode !== 0) throw new Error("the worker did not build");

// 256 random bits each, in the b64token charset.
const token = (): string =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
const operatorToken = token();
const executorToken = token();
const executorId = "rust-worker";

await using hub = createHub({
  ports: {
    logStore: createLogStoreMemory(),
    lease: createLeaseMemory(),
    inbox: createInboxMemory(),
  },
  tokens: {
    operator: [{ id: "tester", token: operatorToken }],
    executor: [{ id: executorId, token: executorToken, serves: ["demo/agent"] }],
  },
  onError: (error, runId) => console.error(`hub: run ${runId}:`, error),
});
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (request) => hub.fetch(request),
});
const endpoint = `http://127.0.0.1:${server.port}`;
const client = createHubClient({ endpoint, token: operatorToken });

// This crate builds for the host's triple (.cargo/config.toml).
const { target_directory } = (await Bun.$`cargo metadata --format-version 1 --no-deps`
  .cwd(spike)
  .quiet()
  .json()) as { target_directory: string };
const triple = (await Bun.$`rustc -vV`.quiet().text()).match(/host: (\S+)/)![1];
const binary = `${target_directory}/${triple}/debug/worker`;
const worker = Bun.spawn([binary, endpoint], {
  env: { ...process.env, HUB_TOKEN: executorToken },
  stderr: "inherit",
});

try {
  const runId = await client.start("demo/agent", {
    trigger: { type: "chat", payload: { text: "hello from the hub" } },
  });
  const report = await client.run(runId, { signal: AbortSignal.timeout(15_000) });
  const events = await client.events(runId);

  let state = runState.init();
  const problems: string[] = [];
  for (const raw of events) {
    const parsed = parseEvent(JSON.parse(JSON.stringify(raw)));
    if (!parsed.ok) {
      problems.push(`seq ${raw.seq}: ${parsed.issues.join("; ")}`);
      break;
    }
    const valid = validateTransition(state, parsed.value);
    if (!valid.ok) {
      problems.push(`seq ${raw.seq}: ${valid.error.code}: ${valid.error.message}`);
      break;
    }
    state = runState.reduce(state, parsed.value);
  }
  const actors = [...new Set(events.slice(1).map((e) => e.actor.executorId))];
  if (actors.length !== 1 || actors[0] !== executorId) {
    problems.push(`events after run.started by ${actors.join(", ")}, not ${executorId}`);
  }
  const ok =
    problems.length === 0 &&
    report.state.status.status === "completed" &&
    state.status.status === "completed";
  console.log(
    JSON.stringify({
      ok,
      runId,
      status: report.state.status.status,
      output: report.state.status.output,
      kinds: events.map((e) => e.kind),
      actors: [...new Set(events.map((e) => e.actor.executorId))],
      problems,
    }),
  );
  process.exitCode = ok ? 0 : 1;
} finally {
  worker.kill();
  await worker.exited;
  server.stop(true);
}
