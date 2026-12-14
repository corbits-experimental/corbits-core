// Workers claiming from one hub: each is offered only runs of the directors
// it holds, and one that cannot reach or authenticate to the hub says so.

import { expect, test } from "bun:test";
import {
  callTool,
  createInferenceScripted,
} from "@corbits-experimental/core-adapter-inference-scripted";
import { defineTool } from "@corbits-experimental/core-adapter-kit";
import { createExecutor } from "@corbits-experimental/core-executor";
import { createHubClient } from "@corbits-experimental/core-client";
import {
  claim,
  EXEC,
  EXECUTOR,
  memoryHub,
  OPERATOR,
  type TestHub,
} from "@corbits-experimental/core-tests-hub";
import { defineAgent } from "@corbits-experimental/core";
import { createWorker, type Worker } from "@corbits-experimental/core-worker";
import { allowAll } from "./hub-support.ts";
import { eventually } from "./support.ts";

const alpha = defineAgent({ id: "alpha", systemPrompt: "a" });
const beta = defineAgent({ id: "beta", systemPrompt: "b" });

// A worker holding `director` that records the runs each claim offered it.
function recording(
  hub: TestHub["hub"],
  director: typeof alpha,
  offered: Map<string, Set<string>>,
): Worker {
  const seen = new Set<string>();
  offered.set(director.ref, seen);
  return createWorker({
    ...hub.connect(EXECUTOR),
    fetch: async (url, init) => {
      const response = await hub.fetch(url, init);
      if (!url.endsWith("/work/claim")) return response;
      const body = (await response.clone().json()) as { runIds: string[] };
      for (const runId of body.runIds) seen.add(runId);
      return response;
    },
    directors: [director],
    backoffMs: 5,
    // No tools port: the default serves the tools the directors carry, here
    // none, so an agent that names no tools lists none.
    ports: {
      inference: createInferenceScripted({
        script: ["ok", "ok", "ok", "ok", "ok"],
      }),
    },
  });
}

test("two workers holding different directors, and no tools, complete every run, each offered only its own", async () => {
  const { hub } = memoryHub();
  const offered = new Map<string, Set<string>>();
  await using a = recording(hub, alpha, offered);
  await using b = recording(hub, beta, offered);
  const client = createHubClient(hub.connect(OPERATOR));
  await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      client.start(i % 2 === 0 ? alpha.ref : beta.ref, {
        input: "hi",
        runId: `r${String(i)}`,
      }),
    ),
  );
  const statuses = async (): Promise<string[]> =>
    (await client.runs()).runs.map((run) => run.status);
  await eventually(async () =>
    (await statuses()).every((status) => status === "completed"),
  );
  expect(await statuses()).toHaveLength(10);
  const sorted = (ref: string): string[] =>
    [...(offered.get(ref) ?? [])].toSorted();
  expect(sorted(alpha.ref)).toEqual(["r0", "r2", "r4", "r6", "r8"]);
  expect(sorted(beta.ref)).toEqual(["r1", "r3", "r5", "r7", "r9"]);
});

test("a claim the hub cannot answer reaches onError, and the worker carries on [hub.workers.on-error]", async () => {
  const errors: unknown[] = [];
  await using worker = createWorker({
    endpoint: "http://127.0.0.1:1",
    token: "ex",
    directors: [alpha],
    backoffMs: 5,
    onError: (error, runId) => {
      expect(runId).toBeUndefined();
      errors.push(error);
    },
  });
  await eventually(() => Promise.resolve(errors.length >= 2));
});

test("a worker runs the tools its directors carry; `client.run(director, start)` starts the run as `start` does, waits until it settles and reports it with its `runId`, and `client.run(runId)` right after an answer waits for the run to take the answer [client.run.start][client.run.queued][readers.settled.run-stops.http]", async () => {
  const { hub } = memoryHub();
  const ask = defineTool({
    name: "ask",
    handler: () => ({ pending: { request: "colour?" } }),
  });
  const asker = defineAgent({ id: "asker", systemPrompt: "a", tools: [ask] });
  await using worker = createWorker({
    ...hub.connect(EXECUTOR),
    directors: [asker],
    backoffMs: 5,
    ports: {
      inference: createInferenceScripted({
        script: [callTool("ask"), "Blue it is."],
      }),
      access: allowAll(),
    },
  });
  const client = createHubClient(hub.connect(OPERATOR));
  const waiting = await client.run(asker, { input: "pick" });
  expect((await client.events(waiting.runId))[0]?.data).toMatchObject({
    directorRef: "asker",
    trigger: { type: "manual", payload: "pick" },
  });
  expect(waiting.waitingOn).toBe("answer");
  expect(waiting.gates.map((gate) => gate.request)).toEqual(["colour?"]);
  await client.answer(waiting.gates[0], { content: "blue" });
  const done = await client.run(waiting.runId);
  expect([done.status, done.output]).toEqual(["completed", "Blue it is."]);
});

test("a worker runs each run's tool with its own director's handler, and the run's labels", async () => {
  const { hub } = memoryHub();
  const seen: string[] = [];
  const lookup = (answer: string) =>
    defineTool({
      name: "lookup",
      handler: (_args, { context }) => {
        seen.push(`${answer} ${context.labels?.["team"] ?? ""}`);
        return answer;
      },
    });
  const tools = (id: string) =>
    defineAgent({ id, systemPrompt: id, tools: [lookup(id)] });
  const [first, second] = [tools("first"), tools("second")];
  await using worker = createWorker({
    ...hub.connect(EXECUTOR),
    directors: [first, second],
    backoffMs: 5,
    ports: {
      inference: createInferenceScripted({
        script: [callTool("lookup"), "done"],
      }),
      access: allowAll(),
    },
  });
  const client = createHubClient(hub.connect(OPERATOR));
  const labels = { team: "billing" };
  expect((await client.run(second, { input: "go", labels })).status).toBe(
    "completed",
  );
  expect(seen).toEqual(["second billing"]);
});

test("a worker refuses a director offering a tool nobody can run", () => {
  const bare = defineAgent({
    id: "bare",
    systemPrompt: "b",
    tools: [{ name: "t", description: "", inputSchema: {} }],
  });
  expect(() =>
    createWorker({ ...memoryHub().hub.connect(EXECUTOR), directors: [bare] }),
  ).toThrow("director bare offers tool t, which has no handler");
});

test("a worker runs its runs on the executor its factory makes, whose executorId is given: the one work.identity answered the worker's credential [executor.id.given]", async () => {
  const { hub } = memoryHub();
  const made: string[] = [];
  const ran = new Set<string>();
  await using worker = createWorker({
    ...hub.connect(EXECUTOR),
    directors: [alpha],
    backoffMs: 5,
    ports: { inference: createInferenceScripted({ script: ["ok"] }) },
    executor: (options) => {
      made.push(options.executorId);
      const executor = createExecutor(options);
      return {
        run: (runId) => {
          ran.add(runId);
          return executor.run(runId);
        },
        stop: () => executor.stop(),
      };
    },
  });
  const client = createHubClient(hub.connect(OPERATOR));
  const { runId, status } = await client.run(alpha, { input: "hi" });
  expect(status).toBe("completed");
  expect([made, [...ran]]).toEqual([[EXEC], [runId]]);
});

// A clock a hundred times the wall's, so the second a hub holds an offered
// run back passes in ten milliseconds.
const hurried = (): (() => Date) => {
  const began = Date.now();
  return () => new Date(began + (Date.now() - began) * 100);
};

test("a run its executor refused the worker tells `onError` as `refused (<code>): <message>` and never tries again, the hub offers again to the next claim, and the refusal writes nothing to its log [hub.workers.run-refused][hub.workers.refusal-unwritten]", async () => {
  const { hub } = memoryHub({ clock: hurried() });
  let tries = 0;
  const told: string[] = [];
  const refusal = { code: "module-version", message: "it reads none" };
  await using worker = createWorker({
    ...hub.connect(EXECUTOR),
    directors: [alpha],
    backoffMs: 1,
    onError: (error) => told.push((error as Error).message),
    executor: () => ({
      run: () => {
        tries += 1;
        return Promise.resolve({ status: "refused", head: 1, refusal });
      },
      stop: () => Promise.resolve(),
    }),
  });
  const client = createHubClient(hub.connect(OPERATOR));
  const runId = await client.start(alpha.ref, { input: "hi" });
  await eventually(() => Promise.resolve(tries > 0));
  await Bun.sleep(100);
  expect(tries).toBe(1);
  expect(told).toEqual(["refused (module-version): it reads none"]);
  await eventually(async () => (await claim(hub)).includes(runId));
  const kinds = (await client.events(runId)).map((event) => event.kind);
  expect(kinds).toEqual(["run.started"]);
});

test("a run whose cycle threw is told to `onError` with its id and tried again after `backoffMs`, when the hub next offers it [hub.workers.retried]", async () => {
  const { hub } = memoryHub({ clock: hurried() });
  const errors: unknown[] = [];
  let tries = 0;
  await using worker = createWorker({
    ...hub.connect(EXECUTOR),
    directors: [alpha],
    backoffMs: 1,
    onError: (error, runId) => errors.push([(error as Error).message, runId]),
    executor: () => ({
      run: () => {
        tries += 1;
        return Promise.reject(new Error("cycle broke"));
      },
      stop: () => Promise.resolve(),
    }),
  });
  const client = createHubClient(hub.connect(OPERATOR));
  const runId = await client.start(alpha.ref, { input: "hi" });
  await eventually(() => Promise.resolve(tries >= 2));
  expect(errors[0]).toEqual(["cycle broke", runId]);
});

test("a worker appends a large result inline, the hub spills it to its blob store, and a reader gets it whole [hub.read.filled][blob.spill.writer-inline]", async () => {
  const { hub } = memoryHub({ spill: {} });
  const dump = defineTool({ name: "dump", handler: () => "x".repeat(20_000) });
  const reader = defineAgent({
    id: "reader",
    systemPrompt: "r",
    tools: [dump],
  });
  await using worker = createWorker({
    ...hub.connect(EXECUTOR),
    directors: [reader],
    backoffMs: 5,
    ports: {
      inference: createInferenceScripted({ script: [callTool("dump"), "ok"] }),
    },
  });
  const client = createHubClient(hub.connect(OPERATOR));
  const { runId, status } = await client.run(reader, { input: "go" });
  expect(status).toBe("completed");
  const stored = await client.events(runId, { stored: true });
  expect(stored.some((e) => e.blobs !== undefined)).toBe(true);
  expect(JSON.stringify(stored)).not.toContain("x".repeat(20_000));
  expect(JSON.stringify(await client.events(runId))).toContain(
    "x".repeat(20_000),
  );
});
