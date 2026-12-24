// What a caller reads of a run and gives to it.
import { expect, test } from "bun:test";
import type { ByteRange } from "@corbits-experimental/core-protocol";
import {
  bytes,
  defineModule,
  imageBlock,
  memory,
  ofKind,
  runtime,
  type,
  workflow,
} from "../../index.ts";
import { assembled } from "../../internal/app/runtime/runtime.ts";
import { says, testRuntime } from "../../testing.ts";
import { ask, bank, clerk, code, paid, refund, talker } from "./pieces.ts";

const waits = workflow({
  name: "w",
  version: "1",
  uses: [bank],
  *run(flow) {
    yield* flow.receive(bank.inputs.paid);
    return yield* flow.receive(bank.inputs.paid);
  },
});
const asks = workflow({
  name: "asks",
  version: "1",
  uses: [bank],
  *run(flow) {
    yield* flow.approve("go");
    return 1;
  },
});

test("push says whether the run took it, and what the drive threw", async () => {
  const stores = memory();
  let isFull = false;
  const app = runtime({
    stores: {
      ...stores,
      logStore: {
        ...stores.logStore,
        append: (...given) =>
          isFull
            ? Promise.reject(new Error("disk full"))
            : stores.logStore.append(...given),
      },
    },
  });
  const run = await app.start(waits);
  const other = defineModule({ name: "other", inputs: { x: type("string") } });
  const wrong = run.push(other.inputs.x("x", { id: "1" }));
  expect(await code(wrong)).toBe("unknown-module");
  const event = await run.push(paid("a"));
  expect([event.kind, event.seq > 1]).toEqual(["input.bank:paid", true]);
  isFull = true;
  expect(await code(run.push(paid("b")))).toBe("Error: disk full");
  await app[Symbol.asyncDispose]();
  expect(await code(run.settled())).not.toBe("HANGS");
});

test("a run that ends before it takes an input says so, and an agent cannot be stopped", async () => {
  await using app = testRuntime({ replies: ["hi"] });
  const one = await app.start(asks);
  await one.gate("go");
  await one.cancel("off");
  expect(await code(one.output())).toBe("cancelled");
  expect(await code(one.push(paid("a")))).toBe("run-ended");
  const chat = app.chat(talker);
  await chat.send("x");
  expect(await code(chat.run.stop("enough"))).toBe("nothing-to-undo");
});

test("calls: as the model read them, in the order asked", async () => {
  await using app = testRuntime({
    replies: [
      says("", {
        calls: [
          refund.calls({ cents: 500 }),
          ask.calls({ q: "?" }),
          refund.calls({ cents: 700 }),
        ],
      }),
      "done",
    ],
  });
  const run = await app.start(clerk, "x");
  await (await run.gate("ask")).answer("42");
  const [first, second] = (await run.settled()).gates;
  await second?.approve();
  await first?.deny("no");
  await run.output();
  expect((await run.calls(ask))[0]?.output).toBe("42");
  const all = await run.calls();
  expect(all.map((c) => [c.tool, c.error?.code ?? c.output])).toEqual([
    ["refund", "denied"],
    ["ask", "42"],
    ["refund", { refunded: 700 }],
  ]);
  expect(all[0]?.error?.message).toContain("declined: no");
});

test("where a run stands: one line for what does not apply", async () => {
  const calls = [refund.calls({ cents: 900 })];
  await using app = testRuntime({ replies: [says("Let me see.", { calls })] });
  const at = await (await app.start(clerk, "x")).settled();
  expect([at.status, at.reply, at.waitingOn, at.error?.code]).toEqual([
    "waiting",
    "Let me see.",
    "answer",
    undefined,
  ]);
  expect(at.gates[0]?.from).toBe("clerk");
});

test("the log: what has happened so far, or from a place on", async () => {
  await using app = testRuntime({ replies: ["hi"] });
  const { run, send } = app.chat(talker);
  await send("x");
  expect(ofKind(await run.log(), "turn.appended")).toHaveLength(2);
  expect((await run.log({ from: 3 }))[0]?.seq).toBe(3);
});

test("after a crash live() finds what was under way, and no child of it", async () => {
  const parent = workflow({
    name: "parent",
    version: "1",
    uses: [asks],
    *run(flow) {
      return yield* flow.child(asks, null);
    },
  });
  const stores = memory();
  const first = runtime({ stores });
  const { id } = await first.start(parent);
  await first.open(parent, id).gate();
  await first[Symbol.asyncDispose]();
  await using next = runtime({ stores, uses: [parent] });
  const [found, ...more] = await next.live();
  expect([found?.id, more]).toEqual([id, []]);
  await (await next.open(parent, id).gate("go")).approve();
  expect(await found?.output()).toBe(1);
});

const ids = async (found: Promise<{ id: string }[]>): Promise<string[]> =>
  (await found).map(({ id }) => id);
test("runs() finds ended ones too, by their labels; delete takes one away with nothing left", async () => {
  await using app = testRuntime();
  const start = async (of: string): Promise<string> => {
    const { id } = await app.start(asks, undefined, { labels: { of } });
    await app.open(id).gate("go");
    return id;
  };
  const a = await start("ann");
  const b = await start("ann");
  await start("bob");
  await app.open(a).cancel("off");
  await app.open(a).settled();
  const labels = { of: "ann" };
  // The one that moved last is the last.
  expect(await ids(app.runs({ labels }))).toEqual([b, a]);
  expect(await ids(app.live({ labels }))).toEqual([b]);
  expect(await ids(app.runs())).toHaveLength(3);
  expect(await code(app.open(b).delete())).toBe("run-live");
  await app.open(a).delete();
  expect(await ids(app.runs({ labels }))).toEqual([b]);
});

test("the bytes of a picture, and a part of them", async () => {
  await using app = testRuntime({ replies: ["nice"] });
  const photo = bytes(new TextEncoder().encode("a picture"), "image/png");
  const run = await app.start(clerk, { content: [imageBlock(photo)] });
  await run.output();
  const [turn] = ofKind(await run.log(), "turn.appended");
  const [image] = turn?.data.turn.content ?? [];
  if (image?.type !== "image" || image.source.kind !== "blob") throw image;
  const { source } = image;
  const read = async (range?: ByteRange): Promise<string> =>
    new Response(await run.bytes(source, range)).text();
  expect(await read()).toBe("a picture");
  expect(await read({ offset: 2, length: 3 })).toBe("pic");
});

test("nothing of a run is kept in memory once it ended", async () => {
  const { made, inside } = assembled({ uses: [asks] });
  await using app = made;
  const runs = await Promise.all([1, 2, 3].map(() => app.start(asks)));
  expect(inside.node.definitions.runs).toHaveLength(3);
  await Promise.all(
    runs.map(async (run) => {
      await (await run.gate("go")).approve();
      await run.output();
    }),
  );
  expect(inside.node.definitions.runs).toEqual([]);
  // Read again, an ended run is found in the store, and still not kept.
  expect((await runs[0]?.settled())?.status).toBe("completed");
  expect(inside.node.definitions.runs).toEqual([]);
});
