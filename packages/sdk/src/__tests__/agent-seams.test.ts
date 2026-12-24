import { expect, test } from "bun:test";
import {
  defineModule,
  OutboundMessage,
  type Cause,
  type Director,
} from "@corbits-experimental/core-protocol";
import {
  asTool,
  run,
  defineAgent,
  defineWorkflow,
  extend,
  type After,
  type SeamContext,
} from "../internal/lower.ts";
import { at, RUN, STARTED } from "./log.ts";
import { begun, mailer } from "./agent-fixtures.ts";

const send = (result?: () => string) =>
  asTool(mailer.ops.send, {
    description: "s",
    ...(result ? { result } : {}),
  });

test("an agent's hash is pinned, with seams and without [sdk.agent.hash]", () => {
  const plain = defineAgent({ id: "a", systemPrompt: "p" });
  const tool = { name: "t", description: "d", inputSchema: {} };
  const busy = defineAgent({
    id: "b",
    systemPrompt: "p",
    tools: [tool, send()],
    conversation: "open",
    compactAtTokens: 5,
    isolation: { credentials: { k: "h" } },
  });
  expect([plain.hash, busy.hash]).toEqual([
    "sha256-2755a7c2e9838912cf1accc415b0c870ccb18db28b1bab38488839b7fc1d12f7",
    "sha256-d553bbfb5bc6d0ec3753f3d91bebac26abc7260edd4f8720cf9a40d5c267892b",
  ]);
});

// A reply stands once the conversation has more than one exchange.
const checked = (ctx: SeamContext): After | undefined =>
  ctx.state.conversation.length > 2 ? {} : { show: "Check it." };

test("`after` is an optional seam whose function is hashed: an agent that sets none hashes as before it existed [sdk.agent.seams][sdk.agent.seam.after.returns]", () => {
  const spec = { id: "a", systemPrompt: "p" };
  const hashes = [
    defineAgent(spec).hash,
    defineAgent({ ...spec, after: checked }).hash,
    defineAgent({ ...spec, after: () => ({ show: "Check it." }) }).hash,
  ];
  expect(hashes[0]).toBe(
    "sha256-2755a7c2e9838912cf1accc415b0c870ccb18db28b1bab38488839b7fc1d12f7",
  );
  expect(new Set(hashes).size).toBe(3);
});

test("an op tool's `result`, when given, and the spec's `config` are hashed [sdk.agent.op-tool.result-hashed][sdk.agent.seam.config-hashed]", () => {
  const spec = { id: "a", systemPrompt: "p" };
  const hashes = [
    defineAgent({ ...spec, tools: [send()] }).hash,
    defineAgent({ ...spec, tools: [send(() => "sent")] }).hash,
    defineAgent({ ...spec, config: { limit: 1 } }).hash,
    defineAgent({ ...spec, config: { limit: 2 } }).hash,
  ];
  expect(new Set(hashes).size).toBe(4);
});

test("defineAgent throws, naming the field, on a `gateTimeoutMs` or `compactAtTokens` that is not a positive integer, a `compactor.keep` below 0, a negative `retry.backoffMs`, two modules of one name and an empty credential name [sdk.agent.define.throws]", () => {
  const spec = { id: "a", systemPrompt: "p" };
  expect(() => defineAgent({ ...spec, gateTimeoutMs: 0 })).toThrow(
    "agent a: gateTimeoutMs must be a positive integer, got 0",
  );
  expect(() =>
    defineAgent({ ...spec, compactor: { name: "c", keep: -1 } }),
  ).toThrow("agent a: compactor.keep must be 0 or a positive integer, got -1");
  expect(() => defineAgent({ ...spec, compactAtTokens: 0 })).toThrow(
    "agent a: compactAtTokens must be a positive integer, got 0",
  );
  const retry = { attempts: 1, backoffMs: -1 };
  expect(() => defineAgent({ ...spec, retry })).toThrow(
    "agent a: retry.backoffMs must be 0 or more",
  );
  const twin = defineModule({
    name: "mailer",
    inputs: { in: OutboundMessage },
  });
  expect(() => defineAgent({ ...spec, modules: [mailer, twin] })).toThrow(
    "a: two modules are named mailer",
  );
  const isolation = { credentials: { "": "handle" } };
  expect(() => defineAgent({ ...spec, tools: [], isolation })).toThrow(
    "agent a: name each of isolation.credentials as its tools read it",
  );
});

const plain = defineAgent({ id: "plain", systemPrompt: "p" });
const layer = (id: string, inner: Director = plain): Director =>
  extend(inner, { id, decide: ({ inner: next }) => next() });

test("`extend` throws on an id that is not letters, digits and `_`, on a wrapped layer whose prefix overlaps its own and on a wrapped tool whose name begins `<id>__`; a layer that names no ref keeps the wrapped director's [sdk.extend.throws#id][sdk.extend.throws#overlap][sdk.extend.throws#tool-prefix][sdk.extend.ref]", () => {
  expect(() => layer("a-b")).toThrow(
    "extend: id a-b must be letters, digits and _, so no id the SDK mints starts with a-b__",
  );
  expect(() => layer("desk", layer("desk"))).toThrow(
    "extend desk: desk already uses ids that desk__ would mint; give the layer another id",
  );
  expect(() => layer("desk", layer("desk__x"))).toThrow("desk__x");
  const tool = { name: "desk__go", description: "d", inputSchema: {} };
  const withTool = defineAgent({ id: "t", systemPrompt: "p", tools: [tool] });
  expect(() => layer("desk", withTool)).toThrow("desk__go");
  expect(layer("outer", layer("inner")).ref).toBe("plain");
});

const named = (ref: string): Director =>
  extend(plain, { id: "l", ref, decide: ({ inner: next }) => next() });

test("`extend` gives the new director the `ref` its layer names, and throws on one that is not a name [sdk.extend.ref][sdk.extend.throws#ref]", () => {
  expect(named("desk/plain").ref).toBe("desk/plain");
  expect(() => named("Desk")).toThrow('extend: ref "Desk" is not a name');
});

test("a layer decides every cause, and `inner` never hands its director a cause of a module it does not carry, nor one that answers the layer's own ids: for those it returns `[]` [sdk.extend.decides][sdk.extend.inner.foreign]", () => {
  const notes = defineModule({
    name: "notes",
    inputs: { noted: OutboundMessage },
  });
  const seen: string[] = [];
  const spy: Director = {
    ref: "spy",
    hash: "h",
    decide: (_state, cause) => {
      seen.push(cause.type);
      return [{ type: "complete" }];
    },
  };
  const mine: (string | undefined)[] = [];
  const wrapped = extend(spy, {
    id: "w",
    modules: [notes],
    decide: (ctx) => {
      mine.push(ctx.mine);
      return ctx.inner();
    },
  });
  const { log } = begun();
  const input = notes.inputs.noted({ to: "x" }, { id: "1" });
  const envelope = { v: 1, runId: RUN, seq: 5, id: "e5", at: at(5) };
  const actor = { executorId: "exec", lease: 1 };
  const event = { ...envelope, actor, ...input };
  const foreign = wrapped.decide(log.state(), {
    type: "input",
    event,
  } as Cause);
  log.decision({ kind: "timer.set", data: { timerId: "w__ping", at: at(9) } });
  const fired = { inputId: "_timer-w__ping", timerId: "w__ping" };
  const timer = log.cause({ kind: "input.timer", data: fired });
  expect([foreign, wrapped.decide(log.state(), timer)]).toEqual([[], []]);
  expect(wrapped.decide(log.state(), STARTED)).toEqual([{ type: "complete" }]);
  expect(seen).toEqual(["started"]);
  expect(mine).toEqual([undefined, "ping", undefined]);
  expect(wrapped.modules).toEqual([notes]);
});

const tool = (description: string) => ({
  name: "go",
  description,
  inputSchema: {},
});
const decide = () => [];

test("`extend` throws on two different tools of one name; the new director holds the wrapped director's child directors, and its hash differs from the wrapped director's and with the layer's id [sdk.extend.hash][sdk.extend.directors][sdk.extend.throws#two-tools]", () => {
  const a = defineAgent({ id: "a", systemPrompt: "p", tools: [tool("x")] });
  const b = defineAgent({ id: "b", systemPrompt: "p", tools: [tool("y")] });
  expect(() => extend(a, { id: "l", directors: [b], decide })).toThrow(
    "extend l: two different tools are named go",
  );
  const flow = defineWorkflow({
    id: "f",
    steps: { x: run(plain) },
  });
  const one = extend(flow, { id: "l", decide });
  const two = extend(flow, { id: "m", decide });
  expect(one.directors).toEqual([plain]);
  expect(new Set([flow.hash, one.hash, two.hash]).size).toBe(3);
});
