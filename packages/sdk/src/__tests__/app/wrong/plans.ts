// What the types refuse in a plan; see tools.ts for how to read it.
import { agent, pending, tool, type } from "../../../index.ts";
import { gave, is, or, plan, type Maybe, type Ref } from "../../../plan.ts";
import { payments } from "../programs/plan.ts";

const editor = agent({ name: "editor", instructions: "x" });
const Draft = type({ draft: "string" });
const ask = tool({
  name: "ask",
  input: Draft,
  run: () => pending<string>("?"),
});
const count = tool({ name: "count", input: Draft, run: () => 3 });
const put = tool({
  name: "put",
  input: type({ n: "number" }),
  run: () => ({ at: "x" }),
});
const later = async (): Promise<boolean> => {
  await Bun.sleep(0);
  return true;
};
const twice = { maxIterations: 2 };

plan({ name: "loops" }, (p) => {
  p.loop("a", editor, "x", { while: ({ output }) => output !== "", ...twice });
  // wrong TS2339: a text has no `ok`
  p.loop("b", editor, "x", { while: ({ output }) => output.ok, ...twice });
  // wrong TS2322: async
  p.loop("c", editor, "x", { while: later, ...twice });
  // wrong TS2345: nothing says how often at the most
  p.loop("d", editor, "x", { while: () => true });
});
plan({ name: "races", input: Draft }, (p) => {
  const first = p.race("f", p.input, (r) => ({
    yes: r.call(ask),
    late: r.wait("1h"),
  }));
  const when = is(first.winner, "yes");
  p.call("h", ask, { draft: gave(first, "yes") }, { when });
  // wrong TS2379: a racer that does not take the race's input
  p.race("g", p.input, (r) => ({ yes: r.call(put), late: r.wait("1h") }));
  // wrong TS2322: no such racer
  p.call("i", ask, { draft: gave(first, "yess") }, { when });
  // wrong TS2322: what either of them gave
  p.call("j", ask, { draft: first.output });
  // wrong TS2561: an option misspelt
  p.send("k", "a@example.com", first.winner, { subjct: "x" });
  // wrong TS2322: a number that a tool gives is at .value
  p.call("l", put, { n: p.call("m", count, { draft: "x" }) });
  // right
  p.call("n", put, { n: p.call("o", count, { draft: "x" }).value });
  // wrong TS2322: a plan's retry has no codes
  p.call("q", ask, p.input, {
    retry: { attempts: 2, backoff: "1s", only: ["down"] },
  });
});
plan({ name: "reads", input: type({ id: "string", n: "number" }) }, (p) => {
  const big = p.compute("big", p.input.n, (n) => n > 100);
  // wrong TS2774: a reference has no value yet
  if (big) p.call("ask", ask, { draft: "1" });
  // wrong TS2774: a reference has no value yet
  p.compute("label", big ? "big" : "small", (l) => l);
  // wrong TS2339: a key the input has not
  p.call("c1", payments.ops.charge, { order: p.input.idd, cents: 1 });
  // wrong TS2322: a text where a number goes
  p.call("c2", payments.ops.charge, { order: "1", cents: p.input.id });
  // wrong TS2322: a text is read whole, and has no length here
  p.call("c3", payments.ops.charge, { order: "1", cents: p.input.id.length });
  // wrong TS2345: async
  p.compute("d", p.input.id, later);
});
plan({ name: "maybe", input: type({ kind: "'a' | 'b'" }) }, (p) => {
  // wrong TS2345: a kind there is not
  p.compute("e", 1, (n) => n, { when: is(p.input.kind, "c") });
  // right
  const when = is(p.input.kind, "a");
  const maybe = p.compute("f", 1, (n) => n, { when });
  // wrong TS2322: what reads a step that may be skipped may be skipped
  const sure: Ref<number> = p.compute("g", maybe, (n) => n);
  // wrong TS2322: also from inside an object
  const deep: Ref<number> = p.compute("h", { a: [maybe] }, ({ a }) => a.length);
  // right
  const fine: Maybe<number> = p.compute("i", { a: maybe }, ({ a }) => a);
  // wrong TS18047: the other one may be there
  p.compute("j", or(maybe, null), (n) => n.toFixed(1));
  // right
  return { sure, deep, fine };
});
