import { expect, test } from "bun:test";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import {
  agent,
  Failed,
  memory,
  pending,
  runtime,
  tool,
} from "@corbits-experimental/core";
import { plan } from "@corbits-experimental/core/plan";
import { scripted, testRuntime } from "@corbits-experimental/core/testing";
import type { Inbox } from "@corbits-experimental/core-protocol";
import { refusal } from "./support.ts";

const greeter = agent({ name: "greeter", instructions: "Greet." });
const BUSY = new Failed({
  message: "busy",
  code: "rate-limited",
  retryable: true,
});

function retrying(backoffMs: number) {
  return agent({
    name: "retrying",
    instructions: "Greet.",
    retry: { attempts: 2, backoffMs },
  });
}

const ask = tool({
  name: "ask",
  description: "Asks a person.",
  run: () => pending("ok?"),
});
const asking = agent({
  name: "asking",
  instructions: "Ask.",
  tools: [ask],
});

test("start only starts the run; run drives it", async () => {
  await using app = testRuntime({ replies: ["hello"] });
  const runId = await app.operator.start(greeter, {
    input: "hi",
    runId: "mine",
  });
  expect<string>(runId).toBe("mine");
  expect((await app.operator.events(runId)).map((e) => e.kind)).toEqual([
    "run.started",
  ]);
  expect((await app.operator.run(runId)).output).toBe("hello");
});

test("a local runtime, which runs every run itself, records the pool a start names on run.started and runs the run all the same [run.pool.local]", async () => {
  await using app = testRuntime({ replies: ["hello"] });
  const ran = await app.operator.run(greeter, { input: "hi", pool: "gpu" });
  expect(ran.output).toBe("hello");
  const [started] = await app.operator.events(ran.runId);
  expect(started?.data).toMatchObject({ pool: "gpu" });
});

test("a local runtime settles a run before it drives it: a run it drives within its bound its own executor takes, and one started and left undriven past scheduleToStartMs it fails schedule-to-start-exceeded [run.unserved.local]", async () => {
  await using app = testRuntime({ replies: ["hello"] });
  const bound = { input: "hi", scheduleToStartMs: 20 };
  expect((await app.operator.run(greeter, bound)).status).toBe("completed");
  const left = await app.operator.start(greeter, bound);
  await app.pass("40ms");
  const report = await app.operator.run(left);
  expect(report.status).toBe("failed");
  expect(report.state.status.error?.code).toBe("schedule-to-start-exceeded");
  expect((await app.operator.events(left)).map((e) => e.kind)).toEqual([
    "run.started",
    "run.failed",
  ]);
});

test("the local runtime pushes a timer's firing once its time has passed by its own clock, and the run carries on [timer.local]", async () => {
  await using app = runtime({ inference: scripted([BUSY, "hello"]) });
  const ran = await app.operator.run(retrying(5), { input: "hi" });
  const kinds = (await app.operator.events(ran.runId)).map((e) => e.kind);
  expect(ran.status).toBe("completed");
  expect(kinds).toContain("input.timer");
});

test("the clock and setTimer decide when timers fire [timer.local.clock]", async () => {
  // Each timer fires at once, and the clock is then at when it was due. The
  // stores keep the time of the machine.
  let now = Date.parse("2026-11-24T10:00:00.000Z");
  await using app = runtime({
    stores: memory(),
    inference: scripted([BUSY, "hello"]),
    clock: () => new Date(now),
    setTimer: (fn, wait) => {
      const due = now + wait;
      const timer = setTimeout(() => {
        now = Math.max(now, due);
        fn();
      });
      return () => {
        clearTimeout(timer);
      };
    },
  });
  const ran = await app.operator.run(retrying(60_000), { input: "hi" });
  expect(ran.status).toBe("completed");
  const { startedAt, endedAt } = ran.state.status;
  expect([startedAt, endedAt]).toEqual([
    "2026-11-24T10:00:00.000Z",
    "2026-11-24T10:01:00.000Z",
  ]);
});

test("a timer whose input cannot be pushed stops the runtime with the error", async () => {
  const held = createInboxMemory();
  const inbox: Inbox = {
    ...held,
    push: (req, signal) =>
      req.input.kind === "input.timer"
        ? Promise.reject(new Error("inbox down"))
        : held.push(req, signal),
  };
  await using app = testRuntime({
    stores: { ...memory(), inbox },
    replies: [BUSY, "hello"],
    now: "2026-11-24T10:00:00.000Z",
  });
  const runId = await app.operator.start(retrying(1_000), { input: "hi" });
  await expect(app.operator.run(runId)).rejects.toThrow("inbox down");
});

test("run settles on an open gate; the answer becomes the tool's result [gate.answer][readers.waiting-absent.ended]", async () => {
  await using app = testRuntime({
    replies: [ask.calls(), "They said yes."],
  });
  const waiting = await app.operator.run(asking, { input: "go" });
  expect(waiting).toMatchObject({ status: "running", waitingOn: "answer" });
  const [row] = waiting.gates;
  expect(row).toMatchObject({ runId: waiting.runId, directorRef: "asking" });
  expect(row?.request).toBe("ok?");
  await app.operator.answer(row, { content: "yes", principal: "pat" });
  const ran = await app.operator.run(waiting.runId);
  expect(ran).toMatchObject({
    status: "completed",
    output: "They said yes.",
    reply: "They said yes.",
    gates: [],
  });
  expect(ran.waitingOn).toBeUndefined();
});

test("the operator's `run` returns a run that waits on a gate as running [readers.report.gates]", async () => {
  await using app = testRuntime({ replies: [ask.calls()] });
  const result = await app.operator.run(asking, { input: "go" });
  expect(result.status).toBe("running");
  expect(result.gates.map((row) => row.request)).toEqual(["ok?"]);
});

test("a failed run resolves its error [readers.report.error]", async () => {
  const refused = { message: "bad key", code: "auth", retryable: false };
  await using app = testRuntime({ replies: [new Failed(refused)] });
  const result = await app.operator.run(greeter, { input: "hi" });
  expect(result.status).toBe("failed");
  expect(result.error).toMatchObject(refused);
});

test("an open conversation settles after each reply and takes the next message [readers.waiting-on#message][readers.report.reply]", async () => {
  const chat = agent({
    name: "chat",
    instructions: "Chat.",
    conversation: true,
  });
  await using app = testRuntime({
    replies: ["Hello.", "Fine, thanks."],
  });
  const first = await app.operator.run(chat, { input: "hi" });
  expect(first).toMatchObject({
    status: "running",
    waitingOn: "message",
    reply: "Hello.",
  });
  await app.operator.send(first.runId, "how are you?");
  const ran = await app.operator.run(first.runId);
  await app.operator.cancel(first.runId, { reason: "done", principal: "pat" });
  const ended = await app.operator.run(first.runId);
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
  await using app = testRuntime({
    replies: [ask.calls()],
  });
  const {
    runId,
    gates: [row],
  } = await app.operator.run(asking, { input: "go", runId: "r1" });
  if (row === undefined) throw new Error("no gate opened");
  const none = { runId, gateId: "g-none" };
  await expect(app.operator.answer(none, { content: "yes" })).rejects.toThrow(
    "no open gate g-none on run r1",
  );
  await expect(
    app.operator.answer(row, { decision: "approved" }),
  ).rejects.toThrow("is an answer gate: answer it with content");
  await expect(
    app.operator.answer(row, {
      content: [{ type: "image", source: { kind: "blob" } }],
    } as never),
  ).rejects.toThrow("answer: ");
  await expect(
    app.operator.answer(undefined, { content: "yes" }),
  ).rejects.toThrow("no open gate to answer");
  await expect(
    app.operator.push(runId, {
      kind: "input.cancel",
      data: { inputId: "x" },
    } as never),
  ).rejects.toThrow("input: data.origin must be");
  await expect(app.operator.run("nobody")).rejects.toThrow(
    "no such run nobody",
  );
  await expect(app.operator.send("no body", "hi")).rejects.toThrow("run id: ");
  await expect(app.operator.start(asking, { runId: "r1" })).rejects.toThrow(
    "run r1 already exists",
  );
  const state = await app.operator.state(runId);
  expect(state.gates).toEqual([
    expect.objectContaining({ gateId: row.gateId }),
  ]);
});

test("a director offering a tool nobody can run is refused at start", async () => {
  const { name, description, inputSchema } = ask;
  const offering = agent({
    name: "asking",
    instructions: "Ask.",
    tools: [{ name, description, inputSchema }],
  });
  await using app = testRuntime();
  const refused = await refusal(app.operator.start(offering, { input: "go" }));
  expect(refused.code).toBe("unserved-tool");
  expect(refused.message).toContain(
    "director asking offers tool ask, which has no handler",
  );
  await using given = testRuntime({ tools: [ask] });
  expect(await given.operator.start(offering, { input: "go" })).toBeString();
});

test("a run whose director the runtime does not know is refused, naming what to do, and stays as it was", async () => {
  const stores = memory();
  const first = testRuntime({ stores });
  const runId = await first.operator.start(greeter, { input: "hi" });
  await first[Symbol.asyncDispose]();
  await using second = testRuntime({ stores });
  const refused = await refusal(second.operator.run(runId));
  expect(refused.code).toBe("unresolved");
  expect(refused.message).toBe(
    `run ${runId} is of greeter, which this runtime does not hold: name it in uses, or open the run with open(greeter, id)`,
  );
  expect((await second.operator.events(runId)).map((e) => e.kind)).toEqual([
    "run.started",
  ]);
});

test("the local runtime, the only executor on its stores, sets failUnresolved: a child run whose director it does not know fails director-not-found instead of waiting [exec.resolve.fail-unresolved.node]", async () => {
  const parent = plan({ name: "parent" }, (p) => {
    p.run("help", { ref: "nobody" }, "hi");
  });
  await using app = testRuntime();
  const { status, state } = await app.operator.run(parent);
  expect(status).toBe("failed");
  const [childId = ""] = Object.keys(state.children);
  const child = await app.operator.state(childId);
  expect(child.status.status).toBe("failed");
  expect(child.status.error?.code).toBe("director-not-found");
});
