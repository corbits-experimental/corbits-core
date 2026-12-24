// What the durable API of this language alone decides, which no row can ask.

import { expect, test } from "bun:test";
import { defineModule } from "@corbits-experimental/core-protocol";
import { type } from "arktype";
import { Flow } from "../internal/durable/flow.ts";
import { Run } from "../internal/conformance/subjects-durable.ts";
import type { Host, Step } from "../internal/durable/step.ts";

const money = type({ amount: "number" });
const { charge, refund } = defineModule({
  name: "till",
  version: 1,
  events: {},
  ops: {
    charge: { input: money, output: money },
    refund: { input: money, output: money, idempotent: true },
  },
}).ops;

type Begun = [name: string, asked: object, undo?: object];

// What a step says of itself when it is begun.
function begun(of: (flow: Flow) => Step<unknown>): Begun {
  const all: Begun[] = [];
  const begin = (...asked: Begun): number => all.push(asked) - 1;
  const flow = new Flow({ begin, answer: () => {} } as never);
  of(flow)[Symbol.iterator]().next();
  return all[0]!;
}

const nameOf = (of: (flow: Flow) => Step<unknown>): string => begun(of)[0];
const isIdempotent = (of: (flow: Flow) => Step<unknown>): boolean =>
  "idempotent" in begun(of)[1];

test("racers in an object are not named by whole numbers", () => {
  const flow = new Flow({} as Host);
  const race = flow.race({ 2: flow.now(), 1: flow.now() });
  expect(() => race.next()).toThrow("not a whole number");
});

test("an undo is idempotent and tried ten times, said or not [sdk.durable.defaults][sdk.durable.undo-retry][durable.undo.record]", () => {
  const [name, asked, undo] = begun((flow) =>
    flow.call("a", {}, { undo: flow.call("un_a", {}) }),
  );
  expect([name, asked]).toEqual(["a", { call: { tool: "a", with: {} } }]);
  expect(undo).toEqual({
    call: { tool: "un_a", with: {} },
    idempotent: true,
    retry: { attempts: 10, backoffMs: 1000 },
  });
});

test("an undo keeps the policy its author gave it", () => {
  const retry = { attempts: 2, backoffMs: 5 };
  const [, , undo] = begun((flow) =>
    flow.call("a", {}, { undo: flow.call("un_a", {}, { retry }) }),
  );
  expect(undo).toMatchObject({ idempotent: true, retry });
});

const PROMPT = { source: { sourceId: "s" }, instructions: "", about: "x" };
const ONE = { amount: 1 };

test("a prompt and an op its module calls idempotent are, unless said otherwise; a call, a child and any other op are not [sdk.durable.defaults]", () => {
  expect(isIdempotent((flow) => flow.prompt(PROMPT))).toBe(true);
  expect(isIdempotent((flow) => flow.op(refund, ONE))).toBe(true);
  expect(isIdempotent((flow) => flow.op(charge, ONE))).toBe(false);
  expect(isIdempotent((flow) => flow.call("a", {}))).toBe(false);
  expect(isIdempotent((flow) => flow.child({ ref: "d" }, 1))).toBe(false);
  const no = { idempotent: false };
  expect(isIdempotent((flow) => flow.prompt(PROMPT, no))).toBe(false);
  expect(isIdempotent((flow) => flow.op(refund, ONE, no))).toBe(false);
});

test("a step without a name is named for what it asks for [sdk.durable.step-name]", () => {
  expect(nameOf((flow) => flow.call("send", {}))).toBe("send");
  expect(nameOf((flow) => flow.op(charge, ONE))).toBe("charge");
  expect(nameOf((flow) => flow.child({ ref: "writer" }, 1))).toBe("writer");
  expect(nameOf((flow) => flow.prompt(PROMPT))).toBe("prompt");
  expect(nameOf((flow) => flow.sleep(1))).toBe("sleep");
  expect(nameOf((flow) => flow.now())).toBe("now");
  expect(nameOf((flow) => flow.undo("send"))).toBe("undoing-send");
});

test("the undo of a step never begun is an error", () => {
  const flow = new Flow({} as Host);
  expect(() => flow.undo(flow.call("a", {}))).toThrow("never begun");
});

test("a function that waits for what is no step fails with not-a-step [sdk.durable.only-steps]", () => {
  const run = new Run(
    { program: [], clock: "2026-11-24T10:00:00.000Z", payload: null, feed: [] },
    function* () {
      yield;
      return null;
    },
  );
  run.start();
  expect(run.log.at(-1)).toMatchObject({
    kind: "run.failed",
    data: { error: { code: "not-a-step" } },
  });
});
