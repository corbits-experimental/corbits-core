// A workflow that is data.
import { expect, test } from "bun:test";
import {
  defineWorkflow,
  from,
  object,
  run,
  tool as step,
} from "../../internal/lower.ts";
import { agent, isFailed, runtime, tool, type } from "../../index.ts";
import { plan } from "../../plan.ts";
import { load } from "../../stored.ts";
import { testRuntime } from "../../testing.ts";
import { createToolsFromHandlers } from "@corbits-experimental/core-adapter-kit";
import { bank, code, paid, thrown } from "./pieces.ts";

const editor = agent({ name: "editor", instructions: "Shorten it." });
const publish = tool({
  name: "publish",
  input: type({ note: "string" }),
  run: ({ note }) => `published: ${note}`,
});
const later = (async () => {
  await Bun.sleep(0);
  return true;
}) as never;

test("an async function is refused where nothing waits for it", () => {
  const says = [
    thrown(() => plan({ name: "p" }, (p) => p.compute("c", 1, later))),
    thrown(() =>
      plan({ name: "p" }, (p) =>
        p.loop("c", editor, "x", { while: later, maxIterations: 2 }),
      ),
    ),
    thrown(() =>
      load(
        { id: "w", steps: { c: { compute: "f" } } },
        { functions: { f: later } },
      ),
    ),
  ];
  expect(says[0]).toContain("step c is async");
  expect(says[1]).toContain("step c: while is async");
  expect(says[2]).toContain("function f is async");
});

test("a document: loaded, run, and refused where it names what nobody holds [sdk.stored.load][sdk.stored.named]", async () => {
  const document = {
    id: "stored",
    steps: {
      edit: { run: "editor" },
      out: {
        tool: "publish",
        input: { object: { note: { from: "steps.edit.output" } } },
      },
    },
    output: { from: "steps.out.output" },
  };
  const stored = load(document, { uses: [editor, publish] });
  expect(stored.hash).toBe(
    defineWorkflow({
      id: "stored",
      steps: {
        edit: run(editor),
        out: step("publish", {
          input: object({ note: from("steps.edit.output") }),
        }),
      },
      output: from("steps.out.output"),
    }).hash,
  );
  await using app = testRuntime({ replies: ["Short."] });
  expect(await (await app.start(stored, "long")).output()).toBe(
    "published: Short.",
  );
  const wrong = {
    id: "w",
    steps: {
      r: { race: { a: { tool: "publsh" }, b: { wait: { forMs: 5 } } } },
    },
  };
  expect(thrown(() => load(wrong, { uses: [publish] }))).toBe(
    "workflow w: a step calls the tool publsh, which uses does not hold; it holds publish",
  );
});

test("a document's module is one that uses holds, its input named as the log spells its kind [sdk.stored.load][sdk.stored.named]", async () => {
  const document = {
    id: "paid",
    steps: { wait: { receive: "bank:paid" } },
    output: { from: "steps.wait.output" },
  };
  expect(() => load(document)).toThrow("names the input bank:paid");
  await using app = testRuntime();
  const begun = await app.start(load(document, { uses: [bank] }));
  await begun.push(paid("ann"), { wait: false });
  expect(await begun.output()).toEqual({ of: "ann" });
});

test("a tool that only the tools port serves is named in uses, and called there", async () => {
  const document = { id: "p", steps: { a: { tool: "list" } } };
  const stored = load(document, { uses: [{ tool: "list" }] });
  const list = tool({ name: "list", run: () => ({ items: [1, 2] }) });
  const tools = createToolsFromHandlers({ tools: [list] });
  await using app = runtime({ adapters: { tools } });
  expect(await (await app.start(stored)).output()).toEqual({
    a: { items: [1, 2] },
  });
  // Named so or held with its code, it is the same workflow.
  expect(stored.hash).toBe(load(document, { uses: [list] }).hash!);
  // Where no port serves it, that is said before there is a run.
  await using bare = runtime();
  expect(await code(bare.start(stored))).toBe("unserved-tool");
});

const refused = (document: unknown): unknown => {
  try {
    return load(document);
  } catch (error) {
    return isFailed(error) ? [error.code, error.message] : error;
  }
};

test("what is wrong with a document is a Failed, with a code and in the words of load", () => {
  const steps = { a: { wait: { forMs: 5 } } };
  expect(refused("x")).toEqual([
    "not-a-workflow",
    "load: a workflow document is an object with steps",
  ]);
  expect(refused({ id: "Bad Id", steps })).toEqual([
    "id",
    'workflow "Bad Id": a name is lowercase letters, digits and -, in parts joined by /',
  ]);
  expect(refused({ id: "w", steps: { a: { run: "kid" } } })).toEqual([
    "unheld",
    expect.stringContaining("step a: names the director kid"),
  ]);
  expect(refused({ id: "w", steps: { a: { tool: "list" } } })).toEqual([
    "unheld",
    "workflow w: a step calls the tool list, which uses does not hold; it holds none",
  ]);
});
