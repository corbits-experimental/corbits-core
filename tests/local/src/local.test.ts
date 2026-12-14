import { expect, test } from "bun:test";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import {
  callTool,
  createInferenceScripted,
} from "@corbits-experimental/core-adapter-inference-scripted";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import {
  createLocalRuntime,
  runLocal,
  virtualTime,
} from "@corbits-experimental/core-local";
import type { Inbox, LogStore } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { memoryStores } from "./support.ts";

const agent = defineAgent({ id: "greeter", systemPrompt: "Greet." });
const BUSY = { message: "busy", code: "rate-limited", retryable: true };

function retrying(backoffMs: number) {
  return defineAgent({
    id: "retrying",
    systemPrompt: "Greet.",
    retry: { attempts: 2, backoffMs },
  });
}

const ask = {
  name: "ask",
  description: "Asks a person.",
  inputSchema: { type: "object" },
};
const asking = defineAgent({
  id: "asking",
  systemPrompt: "Ask.",
  tools: [ask],
});
const askTool = { ...ask, handler: () => ({ pending: { request: "ok?" } }) };

test("start only starts the run; run drives it", async () => {
  await using runtime = createLocalRuntime({ script: ["hello"] });
  const runId = await runtime.start(agent, { input: "hi", runId: "mine" });
  expect<string>(runId).toBe("mine");
  expect((await runtime.events(runId)).map((e) => e.kind)).toEqual([
    "run.started",
  ]);
  expect((await runtime.run(runId)).output).toBe("hello");
});

test("a local runtime, which runs every run itself, records the pool a start names on run.started and runs the run all the same [run.pool.local]", async () => {
  await using runtime = createLocalRuntime({ script: ["hello"] });
  const ran = await runtime.run(agent, { input: "hi", pool: "gpu" });
  expect(ran.output).toBe("hello");
  const [started] = await runtime.events(ran.runId);
  expect(started?.data).toMatchObject({ pool: "gpu" });
});

test("a local runtime settles a run before it drives it: a run it drives within its bound its own executor takes, and one started and left undriven past scheduleToStartMs it fails schedule-to-start-exceeded [run.unserved.local]", async () => {
  await using runtime = createLocalRuntime({ script: ["hello"] });
  const bound = { input: "hi", scheduleToStartMs: 20 };
  expect((await runtime.run(agent, bound)).status).toBe("completed");
  const left = await runtime.start(agent, bound);
  await Bun.sleep(40);
  const report = await runtime.run(left);
  expect(report.status).toBe("failed");
  expect(report.state.status.error?.code).toBe("schedule-to-start-exceeded");
  expect((await runtime.events(left)).map((e) => e.kind)).toEqual([
    "run.started",
    "run.failed",
  ]);
});

test("the local runtime pushes a timer's firing once its time has passed by its own clock, and the run carries on [timer.local]", async () => {
  await using runtime = createLocalRuntime({ script: [BUSY, "hello"] });
  const ran = await runtime.run(retrying(5), { input: "hi" });
  const kinds = (await runtime.events(ran.runId)).map((e) => e.kind);
  expect(ran.status).toBe("completed");
  expect(kinds).toContain("input.timer");
});

test("the clock and setTimer decide when timers fire [timer.local.clock]", async () => {
  const ran = await runLocal(retrying(60_000), {
    input: "hi",
    script: [BUSY, "hello"],
    ...virtualTime("2026-11-24T10:00:00.000Z"),
  });
  expect(ran.status).toBe("completed");
  const { startedAt, endedAt } = ran.state.status;
  expect([startedAt, endedAt]).toEqual([
    "2026-11-24T10:00:00.000Z",
    "2026-11-24T10:01:00.000Z",
  ]);
});

test("a timer whose input cannot be pushed stops the runtime with the error", async () => {
  const memory = createInboxMemory();
  const inbox: Inbox = {
    ...memory,
    push: (req, signal) =>
      req.input.kind === "input.timer"
        ? Promise.reject(new Error("inbox down"))
        : memory.push(req, signal),
  };
  await using runtime = createLocalRuntime({
    ports: { inbox },
    script: [BUSY, "hello"],
    ...virtualTime("2026-11-24T10:00:00.000Z"),
  });
  const runId = await runtime.start(retrying(1_000), { input: "hi" });
  await expect(runtime.run(runId)).rejects.toThrow("inbox down");
});

test("run settles on an open gate; the answer becomes the tool's result [gate.answer][readers.waiting-absent.ended]", async () => {
  await using runtime = createLocalRuntime({
    script: [callTool("ask"), "They said yes."],
    tools: [askTool],
  });
  const waiting = await runtime.run(asking, { input: "go" });
  expect(waiting).toMatchObject({ status: "running", waitingOn: "answer" });
  const [row] = waiting.gates;
  expect(row).toMatchObject({ runId: waiting.runId, directorRef: "asking" });
  expect(row?.request).toBe("ok?");
  await runtime.answer(row, { content: "yes", principal: "pat" });
  const ran = await runtime.run(waiting.runId);
  expect(ran).toMatchObject({
    status: "completed",
    output: "They said yes.",
    reply: "They said yes.",
    gates: [],
  });
  expect(ran.waitingOn).toBeUndefined();
});

test("runLocal returns a run that waits on a gate as running [readers.report.gates]", async () => {
  const result = await runLocal(asking, {
    input: "go",
    script: [callTool("ask")],
    tools: [askTool],
  });
  expect(result.status).toBe("running");
  expect(result.gates.map((row) => row.request)).toEqual(["ok?"]);
});

test("a failed run resolves its error [readers.report.error]", async () => {
  const refused = { message: "bad key", code: "auth", retryable: false };
  const result = await runLocal(agent, { input: "hi", script: [refused] });
  expect(result.status).toBe("failed");
  expect(result.error).toMatchObject(refused);
});

test("an open conversation settles after each reply and takes the next message [readers.waiting-on#message][readers.report.reply]", async () => {
  const chat = defineAgent({
    id: "chat",
    systemPrompt: "Chat.",
    conversation: "open",
  });
  await using runtime = createLocalRuntime({
    script: ["Hello.", "Fine, thanks."],
  });
  const first = await runtime.run(chat, { input: "hi" });
  expect(first).toMatchObject({
    status: "running",
    waitingOn: "message",
    reply: "Hello.",
  });
  await runtime.send(first.runId, "how are you?");
  const ran = await runtime.run(first.runId);
  await runtime.cancel(first.runId, { reason: "done", principal: "pat" });
  const ended = await runtime.run(first.runId);
  expect(ran.state.conversation.map(({ turn }) => turn.role)).toEqual([
    "user",
    "assistant",
    "user",
    "assistant",
  ]);
  expect(ran.reply).toBe("Fine, thanks.");
  expect(ended.status).toBe("cancelled");
  expect(ended.state.status.cancelRequested).toEqual({
    reason: "done",
    origin: "operator",
    principal: "pat",
  });
});

test("a wrong input is refused with the hub's words and never reaches the run [input.accept.same-words][input.push.find-run#malformed-id]", async () => {
  await using runtime = createLocalRuntime({
    script: [callTool("ask")],
    tools: [askTool],
  });
  const {
    runId,
    gates: [row],
  } = await runtime.run(asking, { input: "go", runId: "r1" });
  if (row === undefined) throw new Error("no gate opened");
  const none = { runId, gateId: "g-none" };
  await expect(runtime.answer(none, { content: "yes" })).rejects.toThrow(
    "no open gate g-none on run r1",
  );
  await expect(runtime.answer(row, { decision: "approved" })).rejects.toThrow(
    "is an answer gate: answer it with content",
  );
  await expect(
    runtime.answer(row, {
      content: [{ type: "image", source: { kind: "blob" } }],
    } as never),
  ).rejects.toThrow("answer: ");
  await expect(runtime.answer(undefined, { content: "yes" })).rejects.toThrow(
    "no open gate to answer",
  );
  await expect(
    runtime.push(runId, {
      kind: "input.cancel",
      data: { inputId: "x" },
    } as never),
  ).rejects.toThrow("input: data.origin must be");
  await expect(runtime.run("nobody")).rejects.toThrow("no such run nobody");
  await expect(runtime.send("no body", "hi")).rejects.toThrow("run id: ");
  await expect(runtime.start(asking, { runId: "r1" })).rejects.toThrow(
    "run r1 already exists",
  );
  const state = await runtime.state(runId);
  expect(state.gates).toEqual([
    expect.objectContaining({ gateId: row.gateId }),
  ]);
});

test("a default's option beside the port it configures is refused", () => {
  const inference = createInferenceScripted({ script: [] });
  expect(() =>
    createLocalRuntime({ script: ["hi"], ports: { inference } }),
  ).toThrow("give script or ports.inference, not both");
  expect(() =>
    createLocalRuntime({ onDelta: () => {}, ports: { inference } }),
  ).toThrow("give onDelta or ports.inference, not both");
});

test("a director offering a tool nobody can run is refused at start", async () => {
  await using runtime = createLocalRuntime();
  await expect(runtime.start(asking, { input: "go" })).rejects.toThrow(
    "director asking offers tool ask, which has no handler",
  );
  await using given = createLocalRuntime({ tools: [askTool] });
  expect(await given.start(asking, { input: "go" })).toBeString();
});

test("the local runtime, the only executor on its stores, sets failUnresolved: a run whose director it does not know fails director-not-found instead of waiting [exec.resolve.fail-unresolved.node]", async () => {
  const ports = memoryStores();
  const first = createLocalRuntime({ ports });
  const runId = await first.start(agent, { input: "hi" });
  await first[Symbol.asyncDispose]();
  const second = createLocalRuntime({ ports });
  const ran = await second.run(runId);
  await second[Symbol.asyncDispose]();
  expect(ran.status).toBe("failed");
  expect(ran.error?.code).toBe("director-not-found");
});

// The node reads each event of the log a bounded number of times, however
// long the run: the work grows with the log, not with its square.
test("the events a run's node reads grow linearly with its tool calls", async () => {
  const tool = { name: "t", description: "", inputSchema: {} };
  const eventsRead = async (calls: number): Promise<number> => {
    const store = createLogStoreMemory();
    let read = 0;
    const logStore: LogStore = {
      ...store,
      read: async (req, signal) => {
        const events = await store.read(req, signal);
        read += events.length;
        return events;
      },
    };
    const looping = defineAgent({
      id: "looping",
      systemPrompt: "",
      tools: [tool],
      maxTurns: calls + 5,
    });
    const script = [
      ...Array.from({ length: calls }, () => callTool("t")),
      "done",
    ];
    const result = await runLocal(looping, {
      input: "x",
      script,
      tools: [{ ...tool, handler: () => "r" }],
      ports: { logStore },
    });
    expect(result.status).toBe("completed");
    return read / result.events.length;
  };
  const small = await eventsRead(20);
  const large = await eventsRead(200);
  expect(large).toBeLessThan(small * 1.5);
  expect(large).toBeLessThan(4);
});
