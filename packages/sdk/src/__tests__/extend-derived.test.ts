// `extend`: what a layer's `decide` is given, and the hash, tools, modules
// and child directors of the director it makes.

import { expect, test } from "bun:test";
import {
  defineModule,
  OutboundMessage,
  type Cause,
  type Command,
  type Director,
} from "@corbits-experimental/core-protocol";
import { extend } from "../internal/lower.ts";
import { at, STARTED } from "./log.ts";
import {
  answerGate,
  begun,
  reply,
  source,
  tools,
  usage,
  user,
} from "./agent-fixtures.ts";

const said = (ref: string): Command[] => [
  { type: "fail", error: { message: ref } },
];
// A director that decides `said(ref)` and notes each cause it is handed.
const director = (
  ref: string,
  more: Partial<Director> = {},
  handed: string[] = [],
): Director => ({
  ref,
  hash: `h-${ref}`,
  decide: (_state, cause) => {
    handed.push(`${ref} ${cause.type}`);
    return said(ref);
  },
  ...more,
});
const ended = {
  ok: true as const,
  output: { turn: reply, usage, stopReason: "end" as const },
};

test("a layer's `decide` is given `ctx`, the `state`, the `cause`, `id`, `inner` and `mine`: `id(name)` is `<id>__<name>`, and `mine` is the name when the cause is the outcome of an intent, the firing of a timer or the answer to a gate under that id, else undefined [sdk.extend.context][sdk.extend.context.id][sdk.extend.context.mine]", () => {
  const seen: unknown[] = [];
  const layered = extend(director("d"), {
    id: "w",
    decide: (ctx) => {
      const keys = Object.keys(ctx).filter((k) => k !== "mine");
      seen.push([keys, ctx.cause, ctx.state, ctx.mine, ctx.id("ping")]);
      return [];
    },
  });
  const { log, first } = begun();
  log.decision({ kind: "timer.set", data: { timerId: "w__ping", at: at(9) } });
  log.decision({
    kind: "gate.opened",
    data: { gateId: "w__ask", type: "answer" },
  });
  const input = {
    source,
    turns: [user("Shorten this", 1)],
    tools,
    options: {},
  };
  const own = log.intent("inference", "complete", input, "w__infer");
  const fired = { inputId: "_timer-w__ping", timerId: "w__ping" };
  const causes: [() => Cause, string | undefined][] = [
    [() => STARTED, undefined],
    [() => log.cause({ kind: "input.timer", data: fired }), "ping"],
    [
      () => answerGate(log, "w__ask", { content: "Yes", principal: "pat" }),
      "ask",
    ],
    [() => log.outcome(own, ended), "infer"],
    [() => log.outcome(first, ended), undefined],
  ];
  const expected = causes.map(([next, mine]) => {
    const cause = next();
    const state = log.state();
    layered.decide(state, cause);
    return [["state", "cause", "id", "inner"], cause, state, mine, "w__ping"];
  });
  expect(seen).toEqual(expected);
});

test("`inner()` answers what the wrapped director decides on this cause, and `inner(cause, director)` what one of the layer's `directors` decides on the cause given [sdk.extend.inner]", () => {
  const handed: string[] = [];
  const other = director("other", {}, handed);
  const layered = extend(director("wrapped", {}, handed), {
    id: "w",
    directors: [other],
    decide: ({ cause, inner }) =>
      cause.type === "started" ? inner() : inner(STARTED, other),
  });
  const { log } = begun();
  expect(layered.decide(log.state(), STARTED)).toEqual(said("wrapped"));
  const message = { inputId: "m1", message: { content: "Again?" } };
  const cause = log.cause({ kind: "input.message", data: message });
  expect(layered.decide(log.state(), cause)).toEqual(said("other"));
  expect(handed).toEqual(["wrapped started", "other started"]);
});

const notes = (name: string) =>
  defineModule({ name, inputs: { noted: OutboundMessage } });
const decide = (): Command[] => [];
const tool = (name: string) => ({ name, description: "d", inputSchema: {} });

test("the new director's `hash` changes with the wrapped director's ref and its hash, the layer's `id`, its `ref`, its modules, its `directors`' refs and hashes and the source of its `decide` [sdk.extend.hash]", () => {
  const a = director("a");
  const b = director("b");
  const base = { id: "l", decide };
  const hashes = [
    extend(a, base),
    extend(director("z", { hash: a.hash }), base),
    extend(director("a", { hash: "h-2" }), base),
    extend(a, { ...base, id: "m" }),
    extend(a, { ...base, ref: "named" }),
    extend(a, { ...base, modules: [notes("notes")] }),
    extend(a, { ...base, directors: [b] }),
    extend(a, { ...base, directors: [director("c", { hash: b.hash })] }),
    extend(a, { ...base, directors: [director("b", { hash: "h-2" })] }),
    extend(a, { ...base, decide: ({ inner }) => inner() }),
  ].map((d) => d.hash);
  expect(new Set(hashes).size).toBe(hashes.length);
  expect(extend(director("a"), { id: "l", decide }).hash).toBe(hashes[0] ?? "");
});

test("the new director's `tools` are the wrapped director's and the `directors'`, each once; its `modules` theirs and then the layer's; its `directors` the child directors of both [sdk.extend.tools][sdk.extend.modules][sdk.extend.directors]", () => {
  const [m1, m2, m3] = [notes("one"), notes("two"), notes("three")];
  const [c1, c2] = [director("c1"), director("c2")];
  const [go, x, y] = [tool("go"), tool("x"), tool("y")];
  const a = director("a", { tools: [go, x], modules: [m1], directors: [c1] });
  const b = director("b", {
    tools: [tool("go"), y],
    modules: [m2],
    directors: [c2, c1],
  });
  const made = extend(a, { id: "l", directors: [b], modules: [m3], decide });
  expect(made.tools).toEqual([go, x, y]);
  expect(made.modules).toEqual([m1, m2, m3]);
  expect(made.directors).toEqual([c1, c2]);
});
