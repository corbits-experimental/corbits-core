// oxlint-disable
// (Rows of random JSON, whose types nobody knows: the rules for the
// packages' code are not meant for it.)

// The TypeScript SDK and Core in Rust read the same workflow documents and
// must make the same of them. Two rounds, over documents made at random:
// every one both load has one hash and fits the schema, and what one refuses
// the other does, but for a tool that a program does not hold; then runs of
// the ones that load, some of which go on under another document, each
// decision asked of both and compared to the byte. Exits non-zero on a
// disagreement.
//
//   bun ts/documents.ts <testee> [how many] [seed]

import { readFileSync } from "node:fs";
import { readRun } from "../../../../packages/protocol/src/index.ts";
import {
  corpusValidator,
  MODULES,
} from "../../../../packages/protocol/src/conformance/index.ts";
import {
  causeOf,
  filled,
} from "../../../../packages/sdk/src/internal/conformance/workflow-log.ts";
import { stubFunction } from "../../../../packages/sdk/src/internal/conformance/workflow-stubs.ts";
import { wasm } from "../../../../packages/sdk/src/internal/definition/wasm.ts";
import { loadWorkflow } from "../../../../packages/sdk/src/internal/workflow/load.ts";
import { Played, type Version } from "./played.ts";
import { type Json, type R, documentsOf, rng } from "./random-documents.ts";

const [testee, many = "1500", from = "1"] = process.argv.slice(2);
if (testee === undefined) {
  console.error("usage: bun ts/documents.ts <testee> [how many] [seed]");
  process.exit(2);
}
const COUNT = Number(many);
const SEED = Number(from);

// A library a workflow hashes by its bytes, whatever runs it: its own names
// are what the documents call.
const bytes = readFileSync(
  new URL("../../../../examples/rust/tagline/tagline.wasm", import.meta.url),
);
const library = await wasm(bytes);
const ANSWERS = library.functions;
const address = `sha256-${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}`;

// In a run each answers what a row's function could, so both run the same.
const STUBS: Json = Object.fromEntries(
  ANSWERS.map((name, n) => [
    name,
    [
      { fn: "echo" },
      { fn: "const", value: true },
      { fn: "fail", message: "boom" },
    ][n % 3],
  ]),
);
const { gen, mutate } = documentsOf(ANSWERS);
const REGISTRY: Json = {
  directors: [
    { ref: "editor", hash: `sha256-${"ab".repeat(32)}` },
    { ref: "free" },
  ],
  tools: ["h", "ask"].map((name) => ({
    name,
    description: "H.",
    inputSchema: {
      type: "object",
      properties: { b: {}, a: { type: "number" } },
    },
  })),
  functions: STUBS,
  library: address,
  modules: ["payments"],
};

function loaded(document: Json, functions: Json, takesOver?: string[]): Json {
  const { directors, tools } = REGISTRY;
  const modules = [MODULES["payments"]];
  const registry: Json = { directors, tools, functions, modules };
  return loadWorkflow(document, registry, takesOver ? { takesOver } : {});
}

const real = Object.fromEntries(
  ANSWERS.map((name) => [name, library.fn(name)]),
);
const stubs = Object.fromEntries(
  Object.entries(STUBS).map(([name, stub]) => [
    name,
    stubFunction(stub as Json),
  ]),
);

function theirs(document: Json): { hash?: string; code?: string } {
  try {
    return { hash: loaded(document, real).hash };
  } catch (error) {
    return { code: (error as Json).code ?? "threw" };
  }
}

async function ask(calls: { subject: string; given: Json }[]): Promise<Json[]> {
  const asked = Bun.spawn([testee!, "rows"], { stdin: "pipe", stdout: "pipe" });
  const said = new Response(asked.stdout).text();
  for (const call of calls)
    asked.stdin.write(`${JSON.stringify({ op: "call", ...call })}\n`);
  await asked.stdin.end();
  const lines = (await said).trim().split("\n");
  if (lines.length !== calls.length) throw new Error("the testee stopped");
  return lines.map((line) => JSON.parse(line).answer);
}

// Whether a document fits the JSON Schema of the stored form.
const validator = corpusValidator();
const fits = (document: Json): boolean =>
  validator.check("schemas/workflow-stored.schema.json", document).length === 0;

const problems: string[] = [];
function disagree(what: string, about: unknown): void {
  problems.push(`${what}\n    ${JSON.stringify(about).slice(0, 600)}`);
}

// A tool is a function of the program in Rust, and in TypeScript a name the
// tools port knows: only Rust can say that nobody holds it.
const isTool = (code: string, message: string) =>
  code === "unheld" && message.includes("names the tool");
// The codes that say a document does not fit the schema.
const FORM = new Set(["not-a-workflow", "field", "kind"]);

async function documents(): Promise<void> {
  const made = Array.from({ length: COUNT }, (_, i) => {
    const g = rng(SEED * 100_003 + i);
    const whole = gen(g);
    return i % 3 === 0 ? whole : mutate(g, whole);
  });
  const answers = await ask(
    made.map((document) => ({
      subject: "document.load",
      given: { text: JSON.stringify(document), registry: REGISTRY },
    })),
  );
  let [both, neither, known] = [0, 0, 0];
  made.forEach((document, i) => {
    const [ts, rust] = [theirs(document), answers[i]];
    const message: string = rust.problems?.[0]?.message ?? "";
    if (ts.hash !== undefined && rust.hash !== undefined) {
      both += 1;
      if (ts.hash !== rust.hash) disagree("two hashes of", document);
      if (rust.written !== JSON.stringify(document))
        disagree("written otherwise than read", document);
      if (!fits(document)) disagree("loaded, and unfit", document);
    } else if (ts.hash === undefined && rust.hash === undefined) {
      neither += 1;
      const said = [ts.code!, rust.code].find((code) => FORM.has(code));
      if (said !== undefined && fits(document))
        disagree(`refused as ${said}, and fit`, document);
    } else if (rust.hash !== undefined)
      disagree(`only TypeScript refuses (${ts.code})`, document);
    else if (isTool(rust.code, message)) known += 1;
    else disagree(`only Rust refuses (${rust.code}: ${message})`, document);
  });
  console.log(
    `documents: ${made.length}, both load ${both}, both refuse ${neither}, only Rust refuses ${known}, for a tool nobody holds`,
  );
  if (both === 0) disagree("nothing compared: no document of these", COUNT);
}

// Keys in one order, and the text of a ref as it is. What a module's shape
// says of a value that does not fit is in each language's own words.
function sorted(value: Json): Json {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value === "string")
    return value.replace(/(does not fit [^:]+@\d+\/[^:]+): .*/s, "$1");
  if (value === null || typeof value !== "object") return value;
  const keys = Object.keys(value).sort();
  return Object.fromEntries(keys.map((key) => [key, sorted(value[key])]));
}

const CLOCK = "2026-11-24T10:00:00.000Z";
function versionOf(g: R, document: Json, n: number): Version | undefined {
  const others = ["h0", "h1", "h2"].filter((one) => one !== `h${n}`);
  const takesOver = others.filter(() => g.p(0.25));
  try {
    const director = loaded(document, stubs, takesOver);
    return { document, hash: `h${n}`, takesOver, director };
  } catch {
    return undefined;
  }
}

// The document as someone may have left it: as it was, edited, or another of
// the same step ids.
function revised(g: R, document: Json, calm: boolean): Json {
  const how = g.int(4);
  if (how === 0) return document;
  if (how === 1) return { ...gen(g, calm), id: document.id };
  let made = document;
  for (let n = 0; n <= g.int(3); n++) made = mutate(g, made);
  return made;
}

// The versions a run may be decided by, or none when the document does not
// load. Where the run changes, up to two others that do.
function versionsOf(g: R, document: Json, calm: boolean, changes: boolean) {
  const first = versionOf(g, document, 0);
  if (first === undefined) return undefined;
  const versions = [first];
  for (let n = 1; n < 3 && changes; n++) {
    for (let tries = 0; tries < 8 && versions.length === n; tries++) {
      const other = versionOf(g, revised(g, document, calm), n);
      if (other) versions.push(other);
    }
  }
  return versions;
}

async function decisions(): Promise<void> {
  const calls: { subject: string; given: Json }[] = [];
  const expected: Json[] = [];
  // What TypeScript decides, kept to be asked of Rust.
  const decide = (by: Version, played: Json[], cause: Json): Json[] => {
    const log = structuredClone(played);
    const events = filled(CLOCK, log);
    const read = readRun(events, { modules: [MODULES["payments"]!] });
    if (!read.ok)
      throw new Error(`a log of its own is refused: ${JSON.stringify(read)}`);
    const commands: Json = by.director.decide(
      read.value ?? (read as Json).state,
      causeOf(events, cause),
    );
    const { document: workflow, takesOver } = by;
    calls.push({
      subject: "sdk.workflow.decide",
      given: {
        workflow,
        takesOver,
        registry: REGISTRY,
        clock: CLOCK,
        log,
        cause,
      },
    });
    expected.push(JSON.parse(JSON.stringify({ commands })));
    return commands;
  };
  const tally = { changed: 0, parked: 0, wentOn: 0, denied: 0 };
  let done = 0;
  for (let i = 0; i < COUNT; i++) {
    const g = rng(SEED * 7919 + i);
    const changes = i % 2 === 0;
    const calm = changes && i % 4 !== 0;
    const versions = versionsOf(g, gen(g, calm), calm, changes);
    if (versions === undefined) continue;
    done += 1;
    new Played(g, versions, tally, decide).play();
  }

  if (calls.length === 0)
    return disagree("nothing compared: no run of these", COUNT);
  const answers = await ask(calls);
  answers.forEach((answer, i) => {
    const [ts, rust] = [sorted(expected[i]), sorted(answer)].map((one) =>
      JSON.stringify(one),
    );
    if (ts === rust) return;
    const { workflow, log } = calls[i]!.given;
    disagree(`decided otherwise:\n    TS   ${ts}\n    Rust ${rust}`, {
      workflow,
      last: log.at(-1),
    });
  });
  console.log(
    `runs: ${done}, decisions ${calls.length}, changes of version ${tally.changed}, parked ${tally.parked}, of them left the gate ${tally.wentOn}, failed with workflow-changed ${tally.denied}`,
  );
}

await documents();
await decisions();
for (const problem of problems.slice(0, 10)) console.error(problem);
if (problems.length > 0) {
  console.error(`${problems.length} disagreements`);
  process.exit(1);
}
