// What is inferred, with no annotation: each line fails to compile where the type is another.
import {
  agent,
  anthropic,
  defineModule,
  tool,
  type,
  workflow,
  runtime,
  run,
  pending,
  type Shape,
} from "../../../index.ts";
import { charge, order, refund, shipping, Order } from "./order.ts";
import { lookupOrder, support } from "./support.ts";
type Is<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
const is = <_T extends true>(): void => undefined;
declare const some: <T>() => T;

const zodLike: Shape<{ city: string }> = some();
const weather = tool({
  name: "weather",
  input: zodLike,
  output: type({ c: "number" }),
  run: ({ city }) => Promise.resolve({ c: city.length }),
});
const dated = tool({
  name: "dated",
  run: () => ({ at: new Date(), list: [1] }),
});
const asked = tool({ name: "asked", run: () => pending<{ ok: boolean }>("?") });
const nothing = tool({ name: "nothing", run: () => {} });
const payments = defineModule({
  name: "payments",
  ops: {
    charge: {
      input: type({ cents: "number" }),
      output: type({ id: "string" }),
      idempotent: true,
    },
  },
  inputs: { settled: type({ id: "string" }) },
});
const clerk = agent({ name: "clerk", instructions: "x" });
const judge = agent({
  name: "judge",
  instructions: "x",
  output: type({ ok: "boolean" }),
});

export const all = workflow({
  name: "all",
  version: "1",
  input: Order,
  uses: [
    weather,
    dated,
    asked,
    nothing,
    payments,
    clerk,
    judge,
    shipping,
    charge,
    refund,
  ],
  *run(flow, o) {
    is<
      Is<
        typeof o,
        { id: string; lines: { sku: string; qty: number; cents: number }[] }
      >
    >();
    const w = yield* flow.call(weather, { city: "Lisbon" });
    is<Is<typeof w, { c: number }>>();
    const d = yield* flow.call(dated, {});
    is<Is<typeof d, { at: string; list: number[] }>>();
    const a = yield* flow.call(asked, {});
    is<Is<typeof a, { ok: boolean }>>();
    const n = yield* flow.call(nothing, {});
    is<Is<typeof n, null>>();
    const p = yield* flow.call(payments.ops.charge, { cents: 1 });
    is<Is<typeof p, { id: string }>>();
    const s = yield* flow.receive(payments.inputs.settled);
    is<Is<typeof s, { id: string }>>();
    const c = yield* flow.child(clerk, "x");
    is<Is<typeof c, string>>();
    const j = yield* flow.child(judge, { any: 1 });
    is<Is<typeof j, { ok: boolean }>>();
    const t = yield* flow.child(shipping, { order: "", price: 1 });
    is<Is<typeof t, { tracking: string }>>();
    const both = yield* flow.all([
      flow.now(),
      flow.call(weather, { city: "" }),
    ]);
    is<Is<typeof both, [string, { c: number }]>>();
    const named = yield* flow.all({
      now: flow.now(),
      w: flow.call(weather, { city: "" }),
    });
    is<Is<typeof named, { now: string; w: { c: number } }>>();
    const won = yield* flow.race({
      yes: flow.ask("q", 1, { output: type("boolean") }),
      late: flow.sleep("1h"),
      msg: flow.message(),
    });
    if (won.winner === "yes") is<Is<typeof won.output, boolean>>();
    if (won.winner === "late") is<Is<typeof won.output, null>>();
    if (won.winner === "msg") is<Is<typeof won.output, string>>();
    return { at: new Date(), c };
  },
});
export async function outside(): Promise<void> {
  await using app = runtime();
  const r = await app.start(all, { id: "", lines: [] });
  is<Is<Awaited<ReturnType<typeof r.output>>, { at: string; c: string }>>();
  const said = await app.chat(support).send("x");
  is<
    Is<typeof said, { message: string; topic: "order" | "refund" | "other" }>
  >();
  const one = (await r.calls(charge))[0]!;
  is<Is<typeof one.input, { order: string; cents: number }>>();
  const at = await r.settled();
  if (at.status === "completed") is<Is<typeof at.output.c, string>>();
  const text = await run(clerk, "x");
  is<Is<typeof text, string>>();
  const found = await run(judge, "x");
  is<Is<typeof found, { ok: boolean }>>();
  const none = workflow({
    name: "none",
    version: "1",
    *run(flow) {
      return yield* flow.now();
    },
  });
  is<Is<Awaited<ReturnType<typeof run<null, string>>>, string>>();
  const now = await run(none);
  is<Is<typeof now, string>>();
}
void lookupOrder;
void anthropic;
void order;
