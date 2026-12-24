// A tool that says `approve` is asked about however its run came to be, and never runs unasked.
import { expect, test } from "bun:test";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { defineWorkflow, from, tool as step } from "../../internal/lower.ts";
import { createIsolationInprocess } from "@corbits-experimental/core-adapter-isolation-inprocess";
import type { Director } from "@corbits-experimental/core-protocol";
import { agent, memory, runtime, tool, workflow } from "../../index.ts";
import { plan } from "../../plan.ts";
import { scripted, testRuntime } from "../../testing.ts";
import { elsewhere } from "./elsewhere.ts";
import { big, clerk, refund, refunds, thrown } from "./pieces.ts";

test("a run the operator started, and one of an earlier version, ask", async () => {
  refunds.length = 0;
  await using app = runtime({ inference: big() });
  const report = await app.operator.run(clerk, { input: "x" });
  expect(report.waitingOn).toBe("answer");
  const stores = memory();
  const first = runtime({ stores, inference: big() });
  const run = await first.start(clerk, "x");
  await run.settled();
  await first[Symbol.asyncDispose]();
  const free = tool({ name: "refund", run: () => 1 });
  const v2 = agent({
    name: "clerk",
    instructions: "y",
    tools: [free],
    previous: [clerk],
  });
  await using next = runtime({ stores, uses: [v2], inference: big() });
  expect((await next.open(v2, run.id).gate()).call?.tool).toBe("refund");
  expect(refunds).toEqual([]);
});

test("a crash after the approval does not ask again", async () => {
  refunds.length = 0;
  const stores = memory();
  const first = runtime({ stores, inference: big() });
  const { id } = await first.start(clerk, "x");
  await first.open(clerk, id).settled();
  await first[Symbol.asyncDispose]();
  const inference = scripted(["done"]);
  await using next = runtime({ stores, uses: [clerk], inference });
  await (await next.open(clerk, id).gate("refund")).approve();
  expect(await next.open(clerk, id).output()).toBe("done");
  expect(refunds).toEqual([900]);
});

test("at a node that is not of this package, which asks nobody, the tool does not run", async () => {
  let ran = 0;
  const lone = tool({
    name: "lone",
    approve: true,
    run: () => {
      ran += 1;
    },
  });
  const script = [lone.calls({}).turn, "done"];
  const inference = createInferenceScripted({ script });
  const byOld = agent({ name: "by-old", instructions: "x", tools: [lone] });
  // That a newer runtime met the same tool, and asked, changes nothing here.
  await using newer = testRuntime({ replies: [lone.calls({})] });
  await (await (await newer.start(byOld, "x")).gate("lone")).deny("no");
  const report = await elsewhere(byOld, "x", inference);
  expect(JSON.stringify(report.state.conversation)).toContain(
    "a person must approve",
  );
  const steps = defineWorkflow({
    id: "older",
    tools: [lone],
    steps: { a: step("lone", { input: from("input") }) },
  });
  const { error } = await elsewhere(steps);
  expect(error?.message).toContain("nobody was asked");
  expect(ran).toBe(0);
});

// A director written by hand, that makes the call at once or after it asked.
const byHand = (isAsking: boolean): Director => ({
  ref: "by-hand",
  hash: `sha256-${(isAsking ? "a" : "b").repeat(64)}`,
  tools: [refund],
  decide: (_state, cause) => {
    const call = { id: "c1", name: "refund", arguments: { cents: 900 } };
    const { arguments: args } = call;
    const make = { type: "issue", port: "tools", op: "run" } as const;
    const ask = { type: "issue", port: "access", op: "decide" } as const;
    const context = { callId: "c1", arguments: args };
    const input = { agent: "a", action: "tool:refund", resource: "r", context };
    if (cause.type === "started" && isAsking) return [{ ...ask, input }];
    if (cause.type === "outcome" && cause.event.kind === "outcome.tools.run") {
      return [{ type: "complete" }];
    }
    return [{ ...make, input: { call, grants: [] } }];
  },
});
test("a director written by hand cannot make the call where nobody said yes", async () => {
  refunds.length = 0;
  await using app = testRuntime();
  // One asks nobody; the other asks, is told that a person must, and goes on all the same.
  const codeOf = async (isAsking: boolean): Promise<unknown> => {
    const run = await app.start(byHand(isAsking), null);
    await run.settled();
    return (await run.calls("refund"))[0]?.error?.code;
  };
  const codes = await Promise.all([codeOf(false), codeOf(true)]);
  expect(codes).toEqual(["nobody-asks", "nobody-asks"]);
  expect(refunds).toEqual([]);
});

test("only a plain no lets a call through, and a sandbox is given no tool that asks", async () => {
  const vague = tool({
    name: "vague",
    approve: (() => null) as never,
    run: () => 1,
  });
  await using app = testRuntime({ replies: [vague.calls({})] });
  const by = agent({ name: "by", instructions: "x", tools: [vague] });
  expect((await (await app.start(by, "x")).gate("vague")).reason).toBe(
    "vague needs a person.",
  );
  const boxed = agent({
    name: "boxed",
    instructions: "x",
    tools: [refund],
    isolation: {},
  });
  const isolation = createIsolationInprocess({ tools: () => [] } as never);
  expect(
    thrown(() => runtime({ uses: [boxed], adapters: { isolation } })),
  ).toContain("where nobody can see that a person was asked");
});

test("a workflow and a plan refuse it, since no model calls it there", () => {
  const inWorkflow = thrown(() =>
    workflow({
      name: "w",
      version: "1",
      uses: [refund],
      *run(flow) {
        yield* flow.now();
      },
    }),
  );
  const inPlan = thrown(() =>
    plan({ name: "p" }, (p) => p.call("pay", refund, { cents: 1 })),
  );
  expect(inWorkflow).toContain("ask in a step before it");
  expect(inPlan).toContain("ask in a step before it");
});
