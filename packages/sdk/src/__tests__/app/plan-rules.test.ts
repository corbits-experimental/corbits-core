// What a plan refuses, and what of it may be skipped.
import { expect, test } from "bun:test";
import { run, tool, type } from "../../index.ts";
import { failureOf, is, or, plan, type Plan } from "../../plan.ts";
import { load } from "../../stored.ts";
import { testRuntime } from "../../testing.ts";
import { add, bank, breaks, code, paid, thrown } from "./pieces.ts";

const N = type({ n: "number" });
const refused = (write: (p: Plan<{ n: number }>) => unknown): string =>
  thrown(() => plan({ name: "x", input: N }, write));

const order = (listsTools: boolean) =>
  plan({ name: "order", input: N, listsTools }, (p) => {
    const a = p.call("a", add, { n: p.input.n }, { onFailure: "b" });
    const b = p.call("b", add, { n: 0 }, { when: is(p.input.n, 1) });
    const r = p.run("r", { ref: "reviewer" }, or(a, b), {
      pool: "gpu",
      startWithin: "30s",
    });
    return { r };
  });
const again = [true, false].map((lists) => {
  const made = order(lists);
  const document = structuredClone(made.document());
  expect("tools" in document).toBe(lists);
  const loaded = load(document, { uses: [add, { ref: "reviewer" }] });
  expect(loaded.hash).toBe(made.hash);
  return made.hash;
});
test("a plan is its document: one hash, and tools only where it lists them", async () => {
  expect(new Set(again).size).toBe(2);
  const bad = { n: "x" } as never;
  expect(await code(run(order(false), bad))).toBe("invalid-input");
  const code1 = plan({ name: "c" }, (p) => p.compute("one", 1, (n) => n));
  expect(() => code1.document()).toThrow(
    "step one holds a function (compute) of its own",
  );
});

test("what a reference cannot do is said", () => {
  expect(refused((p) => p.call("a", add, { ...p.input }))).toContain(
    "input is a reference in a plan",
  );
  const text = refused((p) =>
    p.compute("a", `${p.input.n as unknown as number}`, (n) => n),
  );
  expect(text).toContain("write in a text");
});

test("a retry that names codes is refused, since no stored workflow can keep them", () => {
  const retry = { attempts: 2, backoff: "1s", only: ["down"] } as never;
  expect(refused((p) => p.call("a", add, { n: 1 }, { retry }))).toContain(
    "a plan has no retry.only",
  );
});

test("a step that may be skipped skips what reads it, also from inside an object", async () => {
  const w = plan({ name: "w", input: type({ go: "boolean" }) }, (p) => {
    const a = p.compute("a", 1, (n) => n, { when: p.input.go });
    const b = p.compute("b", { deep: [a] }, ({ deep: [n = 0] }) => n + 1);
    return { b: or(b, "none") };
  });
  expect(await run(w, { go: true })).toEqual({ b: 2 });
  expect(await run(w, { go: false })).toEqual({ b: "none" });
});

test("each, receive and wait take when and onFailure, and failureOf says why", async () => {
  const note = tool({
    name: "note",
    input: type({ why: "string" }),
    run: ({ why }) => why,
  });
  const w = plan({ name: "w", input: type({ go: "boolean" }) }, (p) => {
    const all = p.each("all", [{ n: 1 }], breaks, { onFailure: "told" });
    const told = p.call("told", note, { why: failureOf(all).message });
    const came = p.receive("came", bank.inputs.paid, { when: p.input.go });
    const late = p.wait("late", "1ms", { when: p.input.go, input: "waited" });
    return { told: or(told, null), came: or(came, null), late: or(late, null) };
  });
  await using app = testRuntime();
  const skips = await (await app.start(w, { go: false })).output();
  expect(skips.told).toContain("odd");
  expect([skips.came, skips.late]).toEqual([null, null]);
  const one = await app.start(w, { go: true });
  await one.push(paid("a"));
  expect(await one.output()).toMatchObject({
    came: { of: "a" },
    late: "waited",
  });
});

const put = tool({
  name: "put",
  input: N,
  run: ({ n }) => ({ n }),
});
const skipping = (way: "reads" | "or" | "bare") =>
  plan({ name: "p", input: type({ big: "boolean" }) }, (p) => {
    const sum = p.compute("sum", p.input.big, (big) => ({ big, n: 1 }));
    const when = way === "bare" ? p.input.big : sum.big;
    const ask = p.call("ask", put, { n: 1 }, { when });
    if (way === "or") return p.call("then", put, or(ask, { n: 7 }));
    const n = way === "reads" ? sum.n : 1;
    return p.call("then", put, { n }, { after: [ask] });
  });
test("a step that would be skipped with one before it is refused, with the way out", async () => {
  expect(thrown(() => skipping("reads"))).toContain("read or(ask, null)");
  expect(thrown(() => skipping("bare"))).toContain("read or(ask, null)");
  expect(await run(skipping("or"), { big: false })).toEqual({ n: 7 });
});
