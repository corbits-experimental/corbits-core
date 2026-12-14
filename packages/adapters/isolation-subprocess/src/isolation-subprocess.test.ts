import { expect, test } from "bun:test";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sidecarChildSource } from "@corbits-experimental/core-adapter-kit";
import {
  context,
  isolationCases,
  isolationReaderTool,
  live,
  specCrypto,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createIsolationSubprocess } from "./index.ts";

// the crypto port's envelope by the recipe, so the test checks the child
// against the spec rather than against another adapter.
const seal = (
  recipientPublicKey: string,
  plaintext: Uint8Array,
  aad: string,
): Promise<string> =>
  specCrypto(["seal"]).seal({ recipientPublicKey, plaintext, aad });

type Proc = ReturnType<typeof Bun.spawn>;

// Keeps every process the adapter spawns, so a test can watch or kill it.
function spying(): { spawn: typeof Bun.spawn; spawned: Proc[] } {
  const spawned: Proc[] = [];
  const spawn = ((...args: Parameters<typeof Bun.spawn>) => {
    const proc = Bun.spawn(...args);
    spawned.push(proc);
    return proc;
  }) as typeof Bun.spawn;
  return { spawn, spawned };
}

async function started(
  isolation: ReturnType<typeof createIsolationSubprocess>,
  command?: string[],
): Promise<{ sidecarId: never; publicKey: string }> {
  const spec = command === undefined ? {} : { command };
  const result = await isolation.start({ spec }, context(), live());
  if (!result.ok) throw new Error(result.error.message);
  return result.output as { sidecarId: never; publicKey: string };
}

const READER = [
  process.execPath,
  join(import.meta.dir, "__tests__", "fake-reader-server.ts"),
];
const READER_NAME = isolationReaderTool.name;

// A sidecar of a test's own, as one line of script: it says hello with the
// key `k`, then runs `body` for each line the adapter sends, as `message`.
const scripted = (before: string, body: string): string[] => [
  process.execPath,
  "-e",
  `${before}; console.log(JSON.stringify({ type: "hello", publicKey: "k" })); const say = (m) => console.log(JSON.stringify(m)); let rest = ""; const held = []; process.stdin.on("data", (chunk) => { const lines = (rest + chunk).split("\\n"); rest = lines.pop(); for (const line of lines) { const message = JSON.parse(line); ${body} } });`,
];

// A sidecar that says hello and dies as the first message reaches it.
const DYING = scripted("0", "process.exit(1);");

conformance(
  "isolation-subprocess [adapter.isolation.launcher][adapter.sidecar.run]",
  () => {
    const port = createIsolationSubprocess();
    return Promise.resolve({
      port,
      dispose: async () => {
        await port[Symbol.asyncDispose]();
      },
    });
  },
  isolationCases,
  {
    spec: { command: READER },
    reader: READER_NAME,
    dying: { command: DYING },
  },
);

test("stop ends the child, killing one that ignores the stop message [sidecar.adapter.stop]", async () => {
  const { spawn, spawned } = spying();
  const isolation = createIsolationSubprocess({ spawn, stopGraceMs: 100 });
  const hello = JSON.stringify({ type: "hello", publicKey: "k" });
  const deaf = [
    process.execPath,
    "-e",
    `console.log('${hello}'); setInterval(() => {}, 1000);`,
  ];
  const polite = await started(isolation);
  const stubborn = await started(isolation, deaf);

  const stops = await Promise.all(
    [polite, stubborn].map(({ sidecarId }) =>
      isolation.stop({ sidecarId }, context(), live()),
    ),
  );
  expect(stops).toEqual([
    { ok: true, output: {} },
    { ok: true, output: {} },
  ]);
  expect(spawned.map((proc) => proc.exitCode ?? proc.signalCode)).toEqual([
    0,
    "SIGKILL",
  ]);
  const repeat = await isolation.stop(stubborn, context(), live());
  expect(repeat.ok).toBe(true);
});

test("a child that never says hello within the adapter's timeout fails start `start-failed` [sidecar.adapter.start]", async () => {
  const isolation = createIsolationSubprocess({ helloTimeoutMs: 200 });
  const result = await isolation.start(
    {
      spec: {
        command: [process.execPath, "-e", "setInterval(() => {}, 1000)"],
      },
    },
    context(),
    live(),
  );
  expect(result.ok || result.error.code).toBe("start-failed");
});

test("a subprocess sidecar runs in the workdir with the adapter's `env` under the spec's own, and with nothing of the adapter's own environment [sidecar.spec.launch][adapter.isolation.env.not-inherited][adapter.isolation.subprocess.env]", async () => {
  const { spawn, spawned } = spying();
  const workdir = await realpath(tmpdir());
  const isolation = createIsolationSubprocess({
    spawn,
    workdir,
    env: { BASE: "base", SHARED: "base" },
  });
  const report = `console.log(JSON.stringify({ type: "hello", publicKey: JSON.stringify([process.cwd(), process.env.BASE, process.env.SHARED, process.env.HOME ?? null]) })); setInterval(() => {}, 1000);`;
  const result = await isolation.start(
    {
      spec: {
        command: [process.execPath, "-e", report],
        env: { SHARED: "spec" },
      },
    },
    context(),
    live(),
  );
  expect(result.ok && JSON.parse(result.output.publicKey)).toEqual([
    workdir,
    "base",
    "spec",
    null,
  ]);
  await isolation[Symbol.asyncDispose]();
  expect(spawned[0]?.killed || spawned[0]?.exitCode !== null).toBe(true);
});

test("the adapter ignores every line of the sidecar's stdout that is no message of the protocol, text or JSON, and starts on its `hello` [sidecar.adapter.ignores]", async () => {
  const isolation = createIsolationSubprocess();
  const noise = `console.log("starting up"); console.log("{}"); console.log(JSON.stringify({ type: "log", publicKey: "no" }))`;
  const { publicKey } = await started(isolation, scripted(noise, ""));
  expect(publicKey).toBe("k");
  await isolation[Symbol.asyncDispose]();
});

test("two calls pending at once on one sidecar are sent under distinct ids, and each is answered by the `result` carrying its id, whatever order the results come in [sidecar.adapter.call][sidecar.call.id]", async () => {
  const isolation = createIsolationSubprocess();
  // Holds the first call and answers the two in reverse, each result
  // saying the id it was sent under.
  const reversed = `if (message.type === "call") { held.push(message); if (held.length === 2) for (const { id, call } of held.reverse()) say({ type: "result", id, result: { callId: call.id, content: id } }); }`;
  const { sidecarId } = await started(isolation, scripted("0", reversed));
  const called = (id: string) =>
    isolation.call(
      { sidecarId, call: { id, name: "t", arguments: {} }, grants: [] },
      context(),
      live(),
    );
  const results = await Promise.all([called("a"), called("b")]);
  const [a, b] = results.map((r) => (r.ok ? r.output.result : undefined));
  expect([a?.callId, b?.callId]).toEqual(["a", "b"]);
  expect(a?.content).not.toBe(b?.content);
  await isolation[Symbol.asyncDispose]();
});

test("an adapter given no `command` runs the reference sidecar, which opens and holds a delivery and runs no tool: a call is an isError result coded not-found [sidecar.reference]", async () => {
  const isolation = createIsolationSubprocess();
  const { sidecarId, publicKey } = await started(isolation);
  const envelope = await seal(publicKey, new Uint8Array([1]), publicKey);
  const deliver = { sidecarId, envelope, name: "key" };
  expect((await isolation.deliver(deliver, context(), live())).ok).toBe(true);
  const call = { id: "c", name: READER_NAME, arguments: { name: "key" } };
  const answer = await isolation.call(
    { sidecarId, call, grants: [] },
    context(),
    live(),
  );
  expect(answer.ok && answer.output.result).toMatchObject({
    callId: "c",
    isError: true,
    error: { code: "not-found" },
  });
  await isolation[Symbol.asyncDispose]();
});

test("isolation-subprocess runs a Bun subprocess per sidecar, the control channel on its stdio: without a spec `command` the kit's reference sidecar under `bun -e`, with only `PATH` for its env unless `env` is given [adapter.isolation.subprocess.process][adapter.isolation.subprocess.reference][adapter.isolation.subprocess.env]", async () => {
  const launched: unknown[][] = [];
  const spawn = ((...args: Parameters<typeof Bun.spawn>) => {
    launched.push(args);
    return Bun.spawn(...args);
  }) as typeof Bun.spawn;
  const isolation = createIsolationSubprocess({ spawn });
  const first = await started(isolation);
  const second = await started(isolation);
  expect(first.sidecarId).not.toBe(second.sidecarId);
  const reference = [process.execPath, "-e", sidecarChildSource()];
  const stdio = { stdin: "pipe", stdout: "pipe" };
  const env = { PATH: process.env["PATH"] ?? "" };
  expect(launched).toEqual([
    [reference, { ...stdio, stderr: "inherit", env }],
    [reference, { ...stdio, stderr: "inherit", env }],
  ]);
  await isolation[Symbol.asyncDispose]();
});
