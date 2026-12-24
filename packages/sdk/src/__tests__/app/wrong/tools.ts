// What the types refuse: each line that begins with `wrong` says it of what comes next, up to the next such line or `right`.
import {
  agent,
  defineModule,
  fallback,
  run,
  runtime,
  tool,
  type,
} from "../../../index.ts";
import { testRuntime } from "../../../testing.ts";
import type { Inference, Messaging } from "@corbits-experimental/core-protocol";
import { order } from "../programs/order.ts";
import { refund, support } from "../programs/support.ts";

const id = type({ id: "string" });
// wrong TS2353: a tool has no such option
tool({ name: "w1", input: id, needsApproval: true, run: () => 1 });
// wrong TS2561: an option misspelt
tool({ name: "w2", input: id, descripton: "x", run: () => 1 });
// wrong TS2339: a key the input has not
tool({ name: "w3", input: id, run: ({ idd }) => idd });
// wrong TS2322: what it gives is not its output
tool({ name: "w4", output: type({ n: "number" }), run: () => ({ n: "x" }) });
// wrong TS2339: approve reads a key the input has not
tool({ name: "w5", input: id, approve: ({ idd }) => idd === "", run: () => 1 });
// wrong TS2322: neither a shape nor a schema of an object
tool({ name: "w6", input: { type: "string" }, run: () => 1 });
// right
const raw = { type: "object", properties: { n: { type: "number" } } } as const;
tool({ name: "raw", input: raw, run: ({ n }) => Number(n) });
// wrong TS2322: what a schema shows is not known of what comes
tool({ name: "w7", input: raw, run: ({ n }): number => n });
// wrong TS2561: an agent's option misspelt
agent({ name: "w6", instructions: "x", tool: [refund] });
// wrong TS2353: a limit there is not
agent({ name: "w7", instructions: "x", limits: { turns: 5 } });
// wrong TS2555: a fallback needs a model
fallback();
// wrong TS2561: an option of the runtime misspelt
await using app = runtime({ store: 1 });
// wrong TS2741: three stores of four
runtime({
  stores: { logStore: {} as never, lease: {} as never, inbox: {} as never },
});
// wrong TS2345: an input with a key left out
await app.start(order, { id: "A" });
// wrong TS2345: no input where one is needed
await app.start(order);
// wrong TS2551: a key the output has not
const one = await app.start(order, { id: "A", lines: [] });
console.log((await one.output()).trackin);
// right
const clerk = agent({ name: "clerk", instructions: "x" });
// wrong TS2379: no conversation, no chat
app.chat(clerk);
// wrong TS2345: only a text is read piece by piece
app.chat(support).send("x").text("topic");
// wrong TS2561: a key the tool has not
refund.calls({ orderId: "1", euro: 5 });
// wrong TS2339: run gives a promise of the output
await run(order, { id: "a", lines: [] }).output;
// wrong TS2741: the output is another
const other: { nope: string } = await run(order, { id: "a", lines: [] });
// right
console.log(other);
const bank = defineModule({
  name: "bank",
  ops: { pay: { input: type({}), output: type({}) } },
});
const adapter = bank.adapter({ pay: () => ({ ok: true, output: {} }) });
const messaging = {} as Messaging;
runtime({ adapters: { bank: adapter, messaging } });
testRuntime({ adapters: { bank: adapter, messaging } });
// wrong TS2322: a port misspelt
runtime({ adapters: { mesaging: messaging } });
// wrong TS2322: a port misspelt, in a test
testRuntime({ adapters: { mesaging: messaging } });
// wrong TS2322: an adapter under another name than its module's
runtime({ adapters: { banks: adapter } });
// wrong TS2322: the model has an option of its own
runtime({ adapters: { inference: {} as Inference } });
// right
