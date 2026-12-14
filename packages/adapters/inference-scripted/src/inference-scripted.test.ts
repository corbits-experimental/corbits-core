import { expect, test } from "bun:test";
import {
  type Inference,
  type TokenUsage,
  type Turn,
} from "@corbits-experimental/core-protocol";
import {
  context,
  inferenceCases,
  live,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import {
  callTool,
  createInferenceScripted,
  DEFAULT_USAGE,
  say,
  type InferenceRequest,
  type ScriptedTurn,
} from "./index.ts";

const usage: TokenUsage = {
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  thinking: 0,
};
const NOON = new Date("2026-01-01T12:00:00.000Z");
const clock = (): Date => NOON;
const turn = (text: string): Turn => ({
  role: "assistant",
  content: [{ type: "text", text }],
  at: NOON.toISOString(),
});
const reply = (text: string): ScriptedTurn => ({
  content: [{ type: "text", text }],
  usage,
});
const calling: ScriptedTurn = {
  content: [{ type: "tool_call", id: "c1", name: "read", arguments: { p: 1 } }],
  usage,
};
const request: InferenceRequest = {
  source: { sourceId: "test" },
  turns: [turn("hi")],
  tools: [],
};

const read = { name: "read", description: "", inputSchema: {} };

// A script answers in order whatever it is asked, so the fixture's requests
// are told apart by whether they offer a tool, each to a script of its own.
conformance(
  "inference-scripted",
  () => {
    const text = createInferenceScripted({ script: [reply("one")] });
    const call = createInferenceScripted({ script: [calling] });
    const port: Inference = {
      complete: (input, portContext, signal) =>
        (input.tools.length > 0 ? call : text).complete(
          input,
          portContext,
          signal,
        ),
    };
    return Promise.resolve({ port });
  },
  inferenceCases,
  {
    reply: { input: request, text: "one" },
    toolCall: {
      input: { ...request, tools: [read] },
      name: "read",
      arguments: { p: 1 },
    },
  },
);

test("inference-scripted answers each call with the next entry of its script, in order: a `ScriptedTurn` is the assistant turn, stopping `end` when it calls no tool, and a Failure fails the call; `requests` holds every request that took an entry, and past the last entry a call fails `script-exhausted` [adapter.inference.scripted.entry][adapter.inference.scripted.requests][adapter.inference.scripted.script][adapter.inference.scripted.stop-reason]", async () => {
  const failure = {
    message: "rate limited",
    code: "rate-limited",
    retryable: true,
  };
  const inference = createInferenceScripted({
    script: [reply("first"), failure],
    clock,
  });
  expect(await inference.complete(request, context(), live())).toEqual({
    ok: true,
    output: { turn: turn("first"), usage, stopReason: "end" },
  });
  expect(await inference.complete(request, context(), live())).toEqual({
    ok: false,
    error: failure,
  });
  const exhausted = await inference.complete(request, context(), live());
  expect(exhausted.ok || exhausted.error.code).toBe("script-exhausted");
  expect(inference.requests).toEqual([request, request]);
});

test("an inference-scripted reply's `stopReason` defaults to `tool-use` when it calls a tool, and is kept when given [adapter.inference.scripted.stop-reason]", async () => {
  const inference = createInferenceScripted({
    script: [calling, { ...reply("cut"), stopReason: "max-tokens" }],
  });
  const first = await inference.complete(request, context(), live());
  expect(first.ok && first.output.stopReason).toBe("tool-use");
  const second = await inference.complete(request, context(), live());
  expect(second.ok && second.output.stopReason).toBe("max-tokens");
});

test("an aborted inference-scripted call uses no script entry [adapter.inference.scripted.aborted]", async () => {
  const inference = createInferenceScripted({
    script: [reply("kept")],
  });
  expect(
    (await inference.complete(request, context(), AbortSignal.abort())).ok,
  ).toBe(false);
  expect(inference.requests).toEqual([]);
  expect((await inference.complete(request, context(), live())).ok).toBe(true);
});

test("in an inference-scripted script a string entry is `say(string)`, `callTool(name, args)` is a reply calling one tool, and a tool call written without an `id` gets `call-<n>` from its entry's 1-based place in the script (`call-<n>-2` for a second call in the same reply) [adapter.inference.scripted.script][adapter.inference.scripted.call-tool][adapter.inference.scripted.call-id][adapter.inference.scripted.entry]", async () => {
  const inference = createInferenceScripted({
    script: [
      "plain",
      callTool("read", { p: 1 }),
      {
        content: [callTool("a").content[0]!, callTool("b").content[0]!],
      },
    ],
    clock,
  });
  const plain = await inference.complete(request, context(), live());
  expect(plain.ok && plain.output).toEqual({
    turn: turn("plain"),
    usage: DEFAULT_USAGE,
    stopReason: "end",
  });
  const called = await inference.complete(request, context(), live());
  expect(called.ok && called.output.turn.content).toEqual([
    { type: "tool_call", id: "call-2", name: "read", arguments: { p: 1 } },
  ]);
  expect(called.ok && called.output.stopReason).toBe("tool-use");
  const both = await inference.complete(request, context(), live());
  expect(
    both.ok && both.output.turn.content.map((b) => "id" in b && b.id),
  ).toEqual(["call-3", "call-3-2"]);
});

test("`say(text, { thinking, usage })` is a text reply after a thinking block; a reply's `usage` fills in `DEFAULT_USAGE`, `{ input: 10, output: 5, cacheRead: 0, cacheWrite: 0, thinking: 0 }`, field by field [adapter.inference.scripted.say][adapter.inference.scripted.usage]", async () => {
  const inference = createInferenceScripted({
    script: [
      say("Rain.", { thinking: "Five, seven, five.", usage: { input: 900 } }),
    ],
    clock,
  });
  const answered = await inference.complete(request, context(), live());
  expect(answered.ok && answered.output).toEqual({
    turn: {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Five, seven, five." },
        { type: "text", text: "Rain." },
      ],
      at: NOON.toISOString(),
    },
    usage: { input: 900, output: 5, cacheRead: 0, cacheWrite: 0, thinking: 0 },
    stopReason: "end",
  });
  expect(DEFAULT_USAGE).toEqual({ ...usage, input: 10, output: 5 });
});

test("inference-scripted calls `onDelta` once per thinking or text block of each reply, and for a tool call with the opening delta and one fragment holding its arguments serialised, in order, with the `PortContext` of its call [adapter.inference.on-delta][adapter.inference.on-delta.scripted][adapter.inference.on-delta.fragments][adapter.inference.on-delta.tool-call]", async () => {
  const heard: unknown[] = [];
  const inference = createInferenceScripted({
    script: [
      say("done", { thinking: "hmm" }),
      "plain",
      callTool("read", { path: "a.txt" }),
    ],
    onDelta: (delta, at) => heard.push([delta, at]),
  });
  const served = context();
  await inference.complete(request, served, live());
  await inference.complete(request, served, live());
  await inference.complete(request, served, live());
  const call = { type: "tool_call", id: "call-3", name: "read" };
  expect(heard).toEqual([
    [{ type: "thinking", thinking: "hmm" }, served],
    [{ type: "text", text: "done" }, served],
    [{ type: "text", text: "plain" }, served],
    [{ ...call, argumentsJson: "" }, served],
    [{ ...call, argumentsJson: '{"path":"a.txt"}' }, served],
  ]);
});

// Answers by what a request offers and holds, never by its order.
const script = (asked: InferenceRequest) =>
  asked.tools.length > 0
    ? callTool("read")
    : say(`${String(asked.turns.length)} turns`);

test("a function script answers each request from what the request carries, alike on every adapter it is given to; `callTool(name)` calls with arguments `{}`, and a turn's `at` is the `clock`'s time when the reply is sent, the wall clock's without a `clock` [adapter.inference.scripted.function][adapter.inference.scripted.at][adapter.inference.scripted.script][adapter.inference.scripted.call-tool]", async () => {
  const one = createInferenceScripted({ script, clock });
  const other = createInferenceScripted({ script, clock });
  const offered = { ...request, tools: [read] };
  const first = await one.complete(offered, context(), live());
  const again = await other.complete(offered, context(), live());
  expect(first).toEqual(again);
  expect(first.ok && first.output.turn.content).toEqual([
    { type: "tool_call", id: "call-2", name: "read", arguments: {} },
  ]);
  const said = await one.complete(request, context(), live());
  expect(said.ok && said.output.turn).toEqual(turn("1 turns"));
  expect(one.requests).toEqual([offered, request]);
  const before = Date.now();
  const walled = await createInferenceScripted({ script }).complete(
    request,
    context(),
    live(),
  );
  const at = Date.parse(walled.ok ? walled.output.turn.at : "");
  expect(at >= before && at <= Date.now()).toBe(true);
});

test("a function script may answer with a promise, and an abort while it waits answers `aborted`, the request taking no entry in `requests` [adapter.inference.scripted.function.wait][adapter.inference.scripted.function.aborted]", async () => {
  const waiting = Promise.withResolvers<string>();
  const inference = createInferenceScripted({ script: () => waiting.promise });
  const controller = new AbortController();
  const pending = inference.complete(request, context(), controller.signal);
  controller.abort();
  waiting.resolve("late");
  expect(await pending).toEqual({
    ok: false,
    error: { message: "aborted", code: "aborted" },
  });
  expect(inference.requests).toEqual([]);
  const answered = await inference.complete(request, context(), live());
  expect(answered.ok && answered.output.turn.content).toEqual([
    { type: "text", text: "late" },
  ]);
});
