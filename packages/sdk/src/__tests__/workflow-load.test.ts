import { expect, test } from "bun:test";
import {
  defineModule,
  InboundMessage,
} from "@corbits-experimental/core-protocol";
import {
  call,
  compute,
  defineWorkflow,
  equals,
  firstOf,
  from,
  list,
  literal,
  loadWorkflow,
  loop,
  map,
  merge,
  object,
  race,
  receive,
  run,
  send,
  tool,
  wait,
  wasm,
  type LoopContext,
} from "../internal/lower.ts";
import { library, TRAP } from "./wasm-fixtures.ts";
import { editor } from "./workflow-fixtures.ts";
import { running } from "./workflow-running.ts";

const shorter = (round: LoopContext): boolean =>
  String(round.output).length > 9;
const again = (round: LoopContext): object => ({
  text: `Shorter: ${String(round.output)}`,
});
const publishing = {
  name: "publish",
  description: "Publish.",
  inputSchema: {},
};
const registry = {
  directors: [editor],
  tools: [publishing],
  functions: { shorter, again, count: (text: string) => text.length },
};
const reply = { from: "steps.shorten.output" };

const document = {
  id: "launch",
  steps: {
    shorten: {
      loop: "editor",
      while: "shorter",
      carry: "again",
      maxIterations: 3,
    },
    count: { compute: "count", after: ["shorten"] },
    publish: {
      tool: "publish",
      when: { equals: [reply, { literal: "Short." }] },
      retry: { attempts: 2, backoffMs: 10 },
    },
    tell: {
      map: { run: "editor" },
      input: {
        list: [
          { merge: [{ literal: { text: "" } }, { object: { text: reply } }] },
        ],
      },
      tolerate: 1,
    },
    later: { wait: { forMs: 5 }, after: ["publish"] },
    ask: { send: "pat", after: ["later"] },
    pick: {
      race: { approved: { tool: "publish" }, expired: { wait: { forMs: 5 } } },
    },
  },
  tools: ["publish"],
  output: { firstOf: [reply] },
};

const said = from("steps.shorten.output");
const inCode = defineWorkflow({
  id: "launch",
  steps: {
    shorten: loop(editor, { while: shorter, carry: again, maxIterations: 3 }),
    count: compute(registry.functions.count, { after: ["shorten"] }),
    publish: tool("publish", {
      when: equals(said, literal("Short.")),
      retry: { attempts: 2, backoffMs: 10 },
    }),
    tell: map(run(editor), {
      input: list([merge(literal({ text: "" }), object({ text: said }))]),
      tolerate: 1,
    }),
    later: wait({ forMs: 5, after: ["publish"] }),
    ask: send("pat", { after: ["later"] }),
    pick: race({ approved: tool("publish"), expired: wait({ forMs: 5 }) }),
  },
  tools: [publishing],
  output: firstOf(said),
});

test("`loadWorkflow(document, registry)` loads a workflow written as JSON, each step its kind's key and each selector the data its helper answers, to the same director, with the same hash, as the same workflow written with `defineWorkflow`; its directors are named by ref and its tools by name [sdk.stored.load][sdk.stored.same-hash][sdk.stored.step-kind][sdk.stored.named]", () => {
  const written = JSON.parse(JSON.stringify(document)) as typeof document;
  const loaded = loadWorkflow(written, registry);
  expect(loaded.ref).toBe("launch");
  expect(loaded.hash).toBe(inCode.hash);
  expect(loaded.tools).toEqual([publishing]);
});

test("a stored workflow names its functions among `registry.functions`, a table of the registry's own or a WebAssembly library [sdk.stored.named]", async () => {
  const fns = await wasm(library({ functions: { route: TRAP } }));
  const stored = { id: "w", steps: { r: { compute: "route" } } };
  const code = defineWorkflow({
    id: "w",
    steps: { r: compute(fns.fn("route")) },
  });
  expect(loadWorkflow(stored, { functions: fns }).hash).toBe(code.hash);
  expect(() => loadWorkflow(stored, {})).toThrow(
    "workflow w: step r: names the function route, which the registry does not hold; it holds none",
  );
});

const refused = (change: object): string => {
  try {
    loadWorkflow({ ...document, ...change }, registry);
    return "loaded";
  } catch (error) {
    return (error as Error).message;
  }
};
const step = (doc: object) => ({ steps: { ...document.steps, ...doc } });

test("`loadWorkflow` refuses a document naming a function, director or tool the registry does not hold, its message naming the workflow, the step and what is not held [sdk.stored.refused#unheld]", () => {
  expect(refused(step({ count: { compute: "words" } }))).toBe(
    "workflow launch: step count: names the function words, which the registry does not hold; it holds shorter, again, count",
  );
  expect(
    refused(
      step({
        tell: { map: { run: "critic" } },
      }),
    ),
  ).toBe(
    "workflow launch: step tell: names the director critic, which the registry does not hold; it holds editor",
  );
  expect(refused({ tools: ["publish", "delete"] })).toBe(
    "workflow launch: names the tool delete, which the registry does not hold",
  );
});

test("`loadWorkflow` refuses a document that is not an object with steps, that takes a field there is none of, that has a step with none or several of the kinds, or that `defineWorkflow` refuses, its message naming the workflow, the step and the problem [sdk.stored.refused#kinds][sdk.stored.refused#field][sdk.stored.refused#define]", () => {
  expect(refused({ steps: [] })).toBe(
    "loadWorkflow: a workflow document is an object with steps",
  );
  expect(refused({ version: 2 })).toBe(
    "workflow launch: takes no field version",
  );
  expect(refused(step({ later: { sleep: { ms: 5 } } }))).toBe(
    "workflow launch: step later: has none of run, tool, call, send, receive, compute, map, loop, wait, race; a step has one, naming what it calls",
  );
  expect(refused(step({ later: { wait: { forMs: 5 }, send: "pat" } }))).toBe(
    "workflow launch: step later: has send and wait; a step has one of run, tool, call, send, receive, compute, map, loop, wait, race, naming what it calls",
  );
  expect(refused(step({ tell: { map: { input: reply } } }))).toBe(
    "workflow launch: step tell: has none of run, tool, call, send, receive, compute, map, loop, wait, race; a step has one, naming what it calls",
  );
  expect(refused(step({ later: 5 }))).toBe(
    "workflow launch: step later: is not an object",
  );
  expect(
    refused(step({ later: { wait: { forMs: 5 }, afer: ["publish"] } })),
  ).toBe("workflow launch: step later: a wait step takes no field afer");
  // What defineWorkflow refuses, a document is refused for too.
  expect(refused(step({ later: { wait: { forMs: 5 }, after: ["nap"] } }))).toBe(
    "workflow launch: step later: after names nap, which is not a step",
  );
});

const payments = defineModule({
  name: "payments",
  ops: { charge: { input: InboundMessage, output: InboundMessage } },
  inputs: { settled: InboundMessage },
});
const paid = (data: unknown): boolean => data !== null;
const orders = {
  modules: [payments],
  functions: { paid },
  directors: [editor],
};
const order = (steps: object) => ({ id: "order", steps });
const retry = { attempts: 2, backoffMs: 10 };
const charge = { call: "payments:charge", retry };
const settled = { receive: "payments:settled", where: "paid" };
const refusal = (steps: object, holds: object = orders): string => {
  try {
    loadWorkflow(order(steps), holds);
    return "loaded";
  } catch (error) {
    return (error as Error).message;
  }
};

test("what is not data in a stored workflow is named: a module's op and input as `<module>:<name>` among `registry.modules`, a receive's `where` among `registry.functions` [sdk.stored.named][sdk.stored.step-kind]", () => {
  const stored = order({
    charge,
    settled: { ...settled, after: ["charge"] },
    each: { map: charge, after: ["settled"] },
  });
  const code = defineWorkflow({
    id: "order",
    steps: {
      charge: call(payments.ops.charge, { retry }),
      settled: receive(payments.inputs.settled, {
        where: paid,
        after: ["charge"],
      }),
      each: map(call(payments.ops.charge, { retry }), {
        after: ["settled"],
      }),
    },
  });
  const loaded = loadWorkflow(stored, orders);
  expect(loaded.hash).toBe(code.hash);
  expect(loaded.modules).toEqual([payments]);
});

test("`loadWorkflow` refuses a stored op, input or where the registry does not hold, saying what it holds [sdk.stored.refused#unheld]", () => {
  expect(refusal({ charge: { ...charge, call: "payments:refund" } })).toBe(
    "workflow order: step charge: names the op payments:refund, which the registry does not hold; it holds payments:charge",
  );
  expect(refusal({ settled: { ...settled, receive: "billing:settled" } })).toBe(
    "workflow order: step settled: names the input billing:settled, which the registry does not hold; it holds payments:settled",
  );
  expect(refusal({ settled: { ...settled, where: "cleared" } })).toBe(
    "workflow order: step settled: names the function cleared, which the registry does not hold; it holds paid",
  );
});

test("`loadWorkflow` refuses a registry holding two modules of one name [sdk.stored.refused#two-modules]", () => {
  const twin = defineModule({ name: "payments", inputs: {} });
  expect(refusal({ charge }, { modules: [payments, twin] })).toBe(
    "workflow order: its registry: two modules are named payments; a director carries one module of a name",
  );
});

test("a registry names a child it does not hold, and a document reads a ref and a pool as the step starts", () => {
  const loaded = loadWorkflow(
    {
      id: "triage",
      steps: {
        review: { run: "reviewer", pool: "gpu" },
        route: {
          run: { ref: { from: "input.board" }, refs: ["board/legal"] },
          pool: { from: "input.pool" },
          pools: ["eu"],
        },
      },
    },
    { directors: [{ ref: "reviewer" }] },
  );
  const defined = defineWorkflow({
    id: "triage",
    steps: {
      review: run({ ref: "reviewer" }, { pool: "gpu" }),
      route: run(
        { ref: from("input.board"), refs: ["board/legal"] },
        { pool: from("input.pool"), pools: ["eu"] },
      ),
    },
  });
  expect(loaded.hash).toBe(defined.hash);
  expect(loaded.directors ?? []).toEqual([]);
});

test("a step named __proto__ is a step like any other: it runs, and its output is among the run's [sdk.stored.load]", () => {
  const steps = JSON.parse('{ "__proto__": { "compute": "one" } }') as unknown;
  const functions = { one: () => 1 };
  const one = running(loadWorkflow({ id: "w", steps }, { functions }));
  expect(one.state().status.output).toEqual({
    ref: 'json:{"__proto__":1}',
  });
});
