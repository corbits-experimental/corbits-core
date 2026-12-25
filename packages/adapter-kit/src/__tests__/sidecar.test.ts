import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { envelopeHash } from "@corbits-experimental/core-protocol";
import {
  context,
  isolationCases,
  live,
  specCrypto,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { streamLines } from "../internal/lines.ts";
import type { LaunchSidecar } from "../internal/sidecar.ts";
import { createIsolationFromLauncher, sidecarChildSource } from "../index.ts";

// Disposed after each test, pass or fail. (dependency-cruiser's parser cannot
// read `await using` yet.)
const held: AsyncDisposable[] = [];
const hold = <T extends AsyncDisposable>(resource: T): T => {
  held.push(resource);
  return resource;
};
afterEach(async () => {
  await Promise.all(held.splice(0).map((r) => r[Symbol.asyncDispose]()));
});

const options = { helloTimeoutMs: 5_000, stopGraceMs: 500 };

// The child from source, or a command of a test's own, each process kept in
// `spawned` so a test can watch it.
const spawned: ReturnType<typeof Bun.spawn>[] = [];
const launch: LaunchSidecar = (spec) => {
  const proc = Bun.spawn(
    spec.command ?? [process.execPath, "-e", sidecarChildSource()],
    { stdin: "pipe", stdout: "pipe", stderr: "inherit", env: spec.env ?? {} },
  );
  spawned.push(proc);
  return {
    stdin: proc.stdin,
    stdout: proc.stdout,
    exited: proc.exited,
    terminate: async () => {
      proc.kill("SIGKILL");
      await proc.exited;
    },
  };
};

conformance(
  "createIsolationFromLauncher over the kit's child [adapter.isolation.launcher]",
  () => {
    const port = createIsolationFromLauncher({ launch, ...options });
    return Promise.resolve({
      port,
      dispose: async () => {
        await port[Symbol.asyncDispose]();
      },
    });
  },
  isolationCases,
  { spec: {} },
);

test("a `command` in the spec runs as the sidecar: a `call` runs its tool with the call's `context` and answers the tool's result [sidecar.call.run][adapter.tools.handler.context][sidecar.command]", async () => {
  const isolation = hold(createIsolationFromLauncher({ launch, ...options }));
  const command = [
    process.execPath,
    join(import.meta.dir, "fake-context-server.ts"),
  ];
  const started = await isolation.start(
    { spec: { command } },
    context(),
    live(),
  );
  if (!started.ok) throw new Error(started.error.message);
  const { sidecarId } = started.output;
  const served = {
    ...context(),
    principal: "user:ana",
    labels: { team: "billing" },
  };
  const call = { id: "c1", name: "context", arguments: {} };
  const result = await isolation.call(
    { sidecarId, call, grants: [] },
    served,
    live(),
  );
  if (!result.ok) throw new Error(result.error.message);
  expect(result.output.result.content).toEqual(JSON.stringify(served));
});

test("each sidecar is started under a `SidecarId` of its own; disposing stops every one, each child exiting 0 on its `stop`; a stopped one is not-found to deliver [sidecar.stop][sidecar.id.minted][adapter.sidecar.reference]", async () => {
  const isolation = createIsolationFromLauncher({ launch, ...options });
  const from = spawned.length;
  const started = await isolation.start({ spec: {} }, context(), live());
  if (!started.ok) throw new Error(started.error.message);
  const second = await isolation.start({ spec: {} }, context(), live());
  if (!second.ok) throw new Error(second.error.message);
  expect(second.output.sidecarId).not.toBe(started.output.sidecarId);
  await isolation[Symbol.asyncDispose]();
  expect(spawned.slice(from).map((proc) => proc.exitCode)).toEqual([0, 0]);
  const result = await isolation.deliver(
    { sidecarId: started.output.sidecarId, envelope: "e", name: "key" },
    context(),
    live(),
  );
  expect(result.ok || result.error.code).toBe("not-found");
  const unknown = "nobody";
  const stop = await isolation.stop({ sidecarId: unknown }, context(), live());
  expect(stop.ok || stop.error.code).toBe("not-found");
});

test("the sidecar's first line is its `hello`; it ignores a line it cannot parse and answers the next; a `deliver` that opens is answered `delivered` and one that does not `refused`, each with the envelope's hash, and a `call` a `result` under its `id`, one JSON object a line; it exits 0 when its stdin closes [sidecar.wire][sidecar.hello-first][sidecar.ignores-unparsed][sidecar.stop]", async () => {
  const proc = Bun.spawn([process.execPath, "-e", sidecarChildSource()], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
    env: {},
  });
  const lines = streamLines(proc.stdout)[Symbol.asyncIterator]();
  const next = async (): Promise<Record<string, unknown>> =>
    JSON.parse(String((await lines.next()).value)) as Record<string, unknown>;
  const send = (line: string): void => {
    proc.stdin.write(`${line}\n`);
    proc.stdin.flush();
  };
  const hello = await next();
  expect(hello).toEqual({ type: "hello", publicKey: expect.any(String) });
  const key = String(hello["publicKey"]);
  const sealed = (aad: string): Promise<string> =>
    specCrypto(["seal"]).seal({
      recipientPublicKey: key,
      plaintext: new Uint8Array([1]),
      aad,
    });
  const [opens, shut] = [await sealed(key), await sealed("other")];
  send("not json");
  send(JSON.stringify({ type: "deliver", envelope: opens, name: "key" }));
  send(JSON.stringify({ type: "deliver", envelope: shut, name: "key" }));
  const call = { id: "c", name: "t", arguments: {} };
  const asked = { type: "call", id: "7", call, grants: [], context: context() };
  send(JSON.stringify(asked));
  expect([await next(), await next(), await next()]).toEqual([
    { type: "delivered", envelopeHash: await envelopeHash(opens) },
    {
      type: "refused",
      envelopeHash: await envelopeHash(shut),
      message: expect.any(String),
    },
    {
      type: "result",
      id: "7",
      result: expect.objectContaining({ callId: "c" }),
    },
  ]);
  await proc.stdin.end();
  expect(await proc.exited).toBe(0);
});

test("material a sidecar holds is not in its environment, which its children inherit: a tool reading `process.env` after a delivery finds none of it [sidecar.deliver.not-env]", async () => {
  const isolation = hold(createIsolationFromLauncher({ launch, ...options }));
  const command = [
    process.execPath,
    join(import.meta.dir, "fake-context-server.ts"),
  ];
  const started = await isolation.start(
    { spec: { command } },
    context(),
    live(),
  );
  if (!started.ok) throw new Error(started.error.message);
  const { sidecarId, publicKey } = started.output;
  const envelope = await specCrypto(["seal"]).seal({
    recipientPublicKey: publicKey,
    plaintext: new TextEncoder().encode("material-7f3a"),
    aad: publicKey,
  });
  const deliver = { sidecarId, envelope, name: "KEY" };
  expect((await isolation.deliver(deliver, context(), live())).ok).toBe(true);
  const call = { id: "c1", name: "env", arguments: {} };
  const result = await isolation.call(
    { sidecarId, call, grants: [] },
    context(),
    live(),
  );
  if (!result.ok) throw new Error(result.error.message);
  expect(result.output.result.content).toStartWith("{");
  expect(result.output.result.content).not.toContain("material-7f3a");
});

// Stops a sidecar and is then done; prints how long it stayed up after.
const STOP_AND_EXIT = `
  import { Sidecar } from ${JSON.stringify(join(import.meta.dir, "../internal/sidecar.ts"))};
  const { promise: exited, resolve } = Promise.withResolvers();
  const stdin = { write: () => resolve(0), flush: () => 0 };
  const stdout = new ReadableStream();
  const child = { stdin, stdout, exited, terminate: async () => {} };
  const times = { helloTimeoutMs: 1000, stopGraceMs: 4000 };
  await new Sidecar(child, times).stop();
  const from = performance.now();
  process.on("exit", () => console.log(performance.now() - from));
`;

test("a sidecar that exits on `stop` leaves no timer of its grace that keeps the process up", async () => {
  const program = [process.execPath, "-e", STOP_AND_EXIT];
  const proc = Bun.spawn(program, { stdout: "pipe" });
  const stayedMs = await proc.stdout.text();
  expect(await proc.exited).toBe(0);
  expect(stayedMs).not.toBe("");
  expect(Number(stayedMs)).toBeLessThan(1_000);
});
