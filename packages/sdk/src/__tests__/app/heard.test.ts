// What a run was told, it was told: exactly one answer counts, and nothing is said to be received that is not.
import { expect, test } from "bun:test";
import { BlobDescriptor } from "@corbits-experimental/core-protocol";
import {
  agent,
  bytes,
  defineModule,
  Failed,
  memory,
  runtime,
  tool,
  type,
  workflow,
  type Gate,
  type Workflow,
} from "../../index.ts";
import { plan } from "../../plan.ts";
import { testRuntime } from "../../testing.ts";
import { add, bank, code, talker, thrown } from "./pieces.ts";

const asks = (name = "asks") =>
  workflow({
    name,
    version: "1",
    *run(flow) {
      yield* flow.approve("go");
      return "went";
    },
  });

test("of two answers at one moment exactly one counts, whichever handles they come through", async () => {
  await using app = runtime();
  const both = async (
    answers: (a: Gate, b: Gate) => readonly Promise<void>[],
  ): Promise<unknown> => {
    const one = await app.start(asks());
    const first = await one.gate("go");
    const [second] = await app.open(one.id).gates();
    const said = await Promise.all(
      answers(first, second!).map((given) => code(given)),
    );
    return [said, (await one.settled()).status];
  };
  const fine = { gave: undefined };
  const no = await both((a, b) => [a.deny("no"), b.approve()]);
  expect(no).toEqual([[fine, "not-found"], "failed"]);
  const yes = await both((a, b) => [b.approve(), a.deny("no")]);
  expect(yes).toEqual([[fine, "not-found"], "completed"]);
});

test("an answer that could not be written leaves the gate to the next", async () => {
  await using app = testRuntime();
  const run = await app.start(asks());
  const gate = await run.gate("go");
  expect(await code(gate.answer("blue"))).toBe("invalid-request");
  await gate.approve();
  expect(await run.output()).toBe("went");
});

test("a conversation is no child: whoever waited for its end would wait for ever", () => {
  const says = /talker has conversation: true and never ends/u;
  const uses = [talker] as const;
  const as = { name: "w", version: "1", uses };
  // eslint-disable-next-line require-yield
  const child = thrown(() => workflow({ ...as, *run() {} }));
  const asTool = thrown(() =>
    agent({ name: "a", instructions: "x", tools: [talker] }),
  );
  const step = thrown(() =>
    plan({ name: "p" }, (p) => void p.run("a", talker, "x")),
  );
  expect(child).toMatch(says);
  expect(asTool).toMatch(says);
  expect(step).toMatch(says);
});

const other = defineModule({
  name: "other",
  inputs: { came: type({ id: "string" }) },
});
const waits = workflow({
  name: "waits",
  version: "1",
  uses: [bank],
  *run(flow) {
    return yield* flow.receive(bank.inputs.paid);
  },
});
const now = { wait: false } as const;

test("push without waiting refuses at once what the run could only refuse", async () => {
  await using app = runtime();
  const run = await app.start(waits);
  const wrong = JSON.parse('{ "of": 5 }') as { of: string };
  expect(thrown(() => bank.inputs.paid(wrong, { id: "a" }))).toContain(
    "of must be a string",
  );
  const byHand = {
    kind: "input.bank:paid",
    data: { inputId: "bank:a", data: wrong },
  } as never;
  const stranger = other.inputs.came({ id: "1" }, { id: "a" });
  expect(await code(run.push(byHand, now))).toBe("invalid-input");
  expect(await code(run.push(stranger, now))).toBe("unknown-module");
  // Neither is in the log, so the right one may still come under that id.
  const kinds = (await run.log()).map((e) => String(e.kind));
  expect(kinds).not.toContain("input.refused");
  await run.push(bank.inputs.paid({ of: "a" }, { id: "a" }), now);
  expect(await run.output()).toEqual({ of: "a" });
});

const files = defineModule({
  name: "files",
  inputs: { filed: type({ name: "string", file: BlobDescriptor }) },
});

test("an input may hold bytes, and what stands beside them is looked at first", async () => {
  const keeps = workflow({
    name: "keeps",
    version: "1",
    uses: [files],
    *run(flow) {
      return yield* flow.receive(files.inputs.filed);
    },
  });
  await using app = runtime();
  const run = await app.start(keeps);
  const file = bytes(new TextEncoder().encode("hello"), "text/plain");
  const wrong = JSON.parse('{ "name": 5 }') as { name: string };
  const refused = files.inputs.filed({ ...wrong, file }, { id: "a" });
  expect(await code(run.push(refused, now))).toBe("invalid-input");
  await run.push(files.inputs.filed({ name: "a", file }, { id: "a" }));
  const { file: kept } = await run.output();
  expect(kept).toMatchObject({ mediaType: "text/plain", size: 5 });
  expect(kept.blob).toMatch(/^sha256-[0-9a-f]{64}$/u);
});

test("what a run refuses later is told, though nobody waited", async () => {
  const heard: string[] = [];
  await using app = runtime({ onWarning: (m) => heard.push(m) });
  const run = await app.start(waits);
  await run.settled();
  // Written down while the run is under way, and come to after its end.
  await app.operator.cancel(run.id, { reason: "x" });
  await run.push(bank.inputs.paid({ of: "a" }, { id: "a" }), now);
  expect((await run.settled()).status).toBe("cancelled");
  await Bun.sleep(200);
  expect(heard).toHaveLength(1);
  expect(heard[0]).toContain("did not take bank:a (run-ended)");
});

test("a run is not ended through the handle of another definition", async () => {
  await using app = runtime();
  const run = await app.start(asks());
  await run.gate("go");
  const wrong = app.open(asks("others"), run.id);
  const all = [
    wrong.stop("x"),
    wrong.cancel("x"),
    wrong.send("x"),
    wrong.gates(),
    wrong.log(),
    wrong.delete(),
    wrong.push(bank.inputs.paid({ of: "a" }, { id: "a" }), now),
    app.chat(talker, { runId: run.id }).send("x"),
  ];
  const codes = await Promise.all(all.map((one) => code(one)));
  expect(new Set(codes)).toEqual(new Set(["another-definition"]));
  expect((await run.state()).status.status).toBe("running");
});

const changing = (
  version: string,
  isChanged: boolean,
  previous: readonly Workflow[] = [],
) =>
  workflow({
    name: "w",
    version,
    uses: [add],
    previous,
    *run(flow) {
      if (isChanged) yield* flow.call(add, { n: 1 });
      yield* flow.approve("go");
      return version;
    },
  });
async function underWay(stores = memory()): Promise<typeof stores> {
  await using app = runtime({ stores });
  const run = await app.start(changing("1", false), null, { runId: "x" });
  await run.gate("go");
  return stores;
}

test("a changed function is told as the run gets stuck, and the gate says what to do first", async () => {
  const stuckIn = async (held: Workflow): Promise<string> => {
    const stores = await underWay();
    const heard: string[] = [];
    {
      const onWarning = (m: string): void => void heard.push(m);
      await using app = runtime({ stores, uses: [held], onWarning });
      const run = app.open("x");
      await (await run.gate("go")).approve();
      const stuck = await run.gate("durable-changed-1");
      expect(stuck.type).toBe("changed");
      expect(heard.at(-1)).toContain(stuck.reason ?? "no reason");
      // A yes without the mend only asks again.
      await stuck.approve();
      expect((await run.gate("durable-changed-2")).type).toBe("changed");
      expect(heard.filter((m) => m.includes("durable-changed"))).toHaveLength(
        1,
      );
    }
    const mended = changing("2", true, [changing("1", false)]);
    await using app = runtime({ stores, uses: [mended] });
    const run = app.open("x");
    const gate = await run.gate("durable-changed-2");
    await gate.approve();
    expect(await run.output()).toBe("1");
    return gate.reason ?? "";
  };
  const [same, another] = await Promise.all([
    stuckIn(changing("1", true)),
    stuckIn(changing("2", true)),
  ]);
  expect(same).toContain("its version is the same");
  expect(same).toContain("at the step add");
  expect(another).toContain("Put that one into previous and start again");
});

test("where an undo fails, the first reason is the cause", async () => {
  const breaksUndo = tool({
    name: "breaks_undo",
    idempotent: true,
    run: () => {
      throw new Failed({ code: "stuck", message: "x", retryable: false });
    },
  });
  const undoes = workflow({
    name: "undoes",
    version: "1",
    uses: [add, breaksUndo],
    *run(flow) {
      const undo = () => flow.call(breaksUndo, {});
      yield* flow.call(add, { n: 1 }, { undo });
      yield* flow.approve("go");
    },
  });
  await using app = testRuntime();
  const run = await app.start(undoes);
  await (await run.gate("go")).deny("too dear");
  const { error } = await run.settled();
  expect([error?.code, error?.cause]).toMatchObject([
    "not-undone",
    { code: "denied", message: "too dear" },
  ]);
  const thrownOne = await run.output().catch((e: unknown) => e);
  expect((thrownOne as Error).cause).toMatchObject({ code: "denied" });
});
