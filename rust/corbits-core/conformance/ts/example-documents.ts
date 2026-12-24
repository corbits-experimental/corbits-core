// oxlint-disable
// (JSON of any shape, as in documents.ts.)

// The documents of the examples, which Core in Rust makes with its builder
// and whose tests hold to these files, are the workflows that the TypeScript
// SDK reads: each has one hash. The order of `document_built.rs` is written
// here with `defineWorkflow` too, and is that same workflow. Exits non-zero
// on a disagreement.
//
//   bun ts/example-documents.ts <testee>

import { deepStrictEqual, strictEqual } from "node:assert";
import { readFileSync, readdirSync } from "node:fs";
import { MODULES } from "../../../../packages/protocol/src/conformance/index.ts";
import {
  defineWorkflow,
  equals,
  firstOf,
  from,
  literal,
  loadWorkflow,
  object,
  race,
  tool,
  wait,
  wasm,
} from "../../../../packages/sdk/src/internal/lower.ts";

type Json = any;

const [testee] = process.argv.slice(2);
if (testee === undefined) {
  console.error("usage: bun ts/example-documents.ts <testee>");
  process.exit(2);
}

const FOLDER = new URL("../../examples/documents/", import.meta.url);
const files: Record<string, Json> = Object.fromEntries(
  readdirSync(FOLDER).map((file) => [
    file.replace(".json", ""),
    JSON.parse(readFileSync(new URL(file, FOLDER), "utf8")),
  ]),
);

// Functions hash alike in both languages as those of a library do. This one
// and the corpus's own module stand in for what two of the files name.
const bytes = readFileSync(
  new URL("../../../../examples/rust/orders/orders.wasm", import.meta.url),
);
const library = await wasm(bytes);
files["loop"].steps.shorten.while = "settles";
files["loop"].steps.shorten.carry = "validate";
files["order"].steps.paid.receive = "payments:receipt";

const TOOLS = [
  "ask_editor",
  "ask_manager",
  "ask_reviewer",
  "charge",
  "notify",
  "publish",
  "release",
  "reserve",
].map((name) => ({
  name,
  description: "Does it.",
  inputSchema: { type: "object", properties: {} },
}));
const DIRECTORS = ["editor", "reviewer", "writer"].map((ref, n) => ({
  ref,
  hash: `sha256-${`${n}a`.repeat(32)}`,
}));

/** The hash each language gives a file. */
async function hashes(document: Json): Promise<[string, string]> {
  const named: Json = { directors: DIRECTORS, tools: TOOLS };
  const functions = Object.fromEntries(
    library.functions.map((fn) => [fn, library.fn(fn)]),
  );
  const theirs = loadWorkflow(document, {
    ...named,
    functions,
    modules: [MODULES["payments"]],
  } as Json);

  const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  const stubs = library.functions.map((fn) => [fn, { fn: "echo" }]);
  const registry = {
    ...named,
    functions: Object.fromEntries(stubs),
    library: `sha256-${digest}`,
    modules: ["payments"],
  };
  const given = { text: JSON.stringify(document), registry };
  const call = { op: "call", subject: "document.load", given };
  const asked = Bun.spawn([testee!, "rows"], {
    stdin: new Blob([`${JSON.stringify(call)}\n`]),
    stdout: "pipe",
  });
  const said = JSON.parse(await new Response(asked.stdout).text());
  return [theirs.hash!, said.answer.hash ?? JSON.stringify(said)];
}

const order = object({ order: from("input.id"), cents: from("input.cents") });
const yes = equals(from("steps.answer.output.output"), literal("yes"));
const built = defineWorkflow({
  id: "shop/order",
  steps: {
    shelf: tool("reserve", {
      input: object({ order: from("input.id"), item: from("input.item") }),
      retry: { attempts: 3, backoffMs: 1000 },
    }),
    answer: race(
      { manager: tool("ask_manager"), nobody: wait({ forMs: 86_400_000 }) },
      { input: order },
    ),
    paid: tool("charge", {
      input: order,
      when: yes,
      retry: { attempts: 3, backoffMs: 10_000 },
      timeoutMs: 30_000,
      compensate: "release",
    }),
    release: tool("release", {
      input: object({
        shelf: from("steps.shelf.output"),
        why: from("steps.paid.error.message"),
      }),
    }),
    let_go: tool("release", {
      input: object({ shelf: from("steps.shelf.output"), why: literal(null) }),
      when: equals(yes, literal(false)),
    }),
  },
  output: firstOf(from("steps.paid.output.number"), literal("not approved")),
});

deepStrictEqual(Object.keys(files).sort(), [
  "built",
  "compensate",
  "deadline",
  "fan_out",
  "loop",
  "order",
]);
for (const [name, document] of Object.entries(files)) {
  const [theirs, ours] = await hashes(document);
  strictEqual(ours, theirs, name);
  if (name === "built") strictEqual(built.hash, theirs, "defineWorkflow's");
  console.log(name, theirs);
}
