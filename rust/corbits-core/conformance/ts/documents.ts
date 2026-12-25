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
import { fnv1a64, readRun } from "../../../../packages/protocol/src/index.ts";
import {
  corpusValidator,
  MODULES,
} from "../../../../packages/protocol/src/conformance/index.ts";
import {
  causeOf,
  filled,
} from "../../../../packages/sdk/src/internal/conformance/workflow-log.ts";
import { stubFunction } from "../../../../packages/sdk/src/internal/conformance/workflow-stubs.ts";
import { wasm } from "../../../../packages/sdk/src/internal/wasm.ts";
import { loadWorkflow } from "../../../../packages/sdk/src/internal/workflow/load.ts";
import {
  type Json,
  type R,
  VALS,
  documentsOf,
  rng,
} from "./random-documents.ts";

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

const isChange = (gateId: unknown) =>
  String(gateId).startsWith("workflow-changed-");

const CLOCK = "2026-11-24T10:00:00.000Z";
const PAYLOADS: Json[] = [
  ...VALS,
  { a: 1, list: [1, 2] },
  { a: 2, b: "x", list: ["q"] },
  { list: [{ a: 1 }], a: 1 },
];
const toolOutput = (g: R) => {
  const v = g.pick(VALS);
  switch (g.int(8)) {
    case 0:
      return {
        callId: "c",
        content: "",
        pending: { request: g.pick(["?", { q: 1 }]) },
      };
    case 1:
      return { callId: "c", content: "nope", isError: true };
    case 2:
      return { callId: "c", content: [{ type: "text", text: "hi" }] };
    case 3:
      return {
        callId: "c",
        content: [
          { type: "text", text: "a" },
          { type: "text", text: '{"x":1}' },
        ],
      };
    case 4:
      return { callId: "c", content: "plain" };
    case 5:
      return { callId: "c", content: "s" };
    case 6:
      return { callId: "c", content: '{"b":2,"a":1}' };
    default:
      return { callId: "c", content: JSON.stringify(v) };
  }
};
const failure = (g: R) =>
  g.pick([
    { message: "busy" },
    { message: "no", code: "declined" },
    { message: "slow", retryAfterMs: 7000 },
    { message: "gone", code: "interrupted" },
    { message: "x", code: "invalid-request" },
    { message: "p", code: "port-error" },
  ]);

// What a run may be decided by: a document, its hash, and the hashes it takes
// over. The hashes are made up, since the log alone tells of them.
interface Version {
  readonly document: Json;
  readonly hash: string;
  readonly takesOver: string[];
  readonly director: Json;
}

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

async function decisions(): Promise<void> {
  const calls: { subject: string; given: Json }[] = [];
  const expected: Json[] = [];
  let [done, changed, parked, wentOn, denied] = [0, 0, 0, 0, 0];
  for (let i = 0; i < COUNT; i++) {
    const g = rng(SEED * 7919 + i);
    const changes = i % 2 === 0;
    const calm = changes && i % 4 !== 0;
    const d = gen(g, calm);
    let now = versionOf(g, d, 0);
    if (now === undefined) continue;
    const versions = [now];
    for (let n = 1; n < 3 && changes; n++) {
      for (let tries = 0; tries < 8 && versions.length === n; tries++) {
        const other = versionOf(g, revised(g, d, calm), n);
        if (other) versions.push(other);
      }
    }
    done += 1;
    const payload = g.pick(PAYLOADS);
    const log: any[] = [];
    const add = (e: any) => {
      log.push({ ...e });
      return log.length;
    };
    add({
      kind: "run.started",
      data: { directorRef: d.id, trigger: { type: "manual", payload } },
    });
    const resolve = (by: string) =>
      add({
        kind: "director.resolved",
        data: {
          directorRef: d.id,
          directorHash: now!.hash,
          modules: [{ name: "payments", version: 1 }],
        },
        causationId: by,
      });
    resolve("e1");
    const intents: any[] = [],
      timers = new Map<string, any>(),
      gates = new Set<string>(),
      kids: string[] = [];
    let over = false;
    let nIn = 0;
    const step = (cause: Json, by: string) => {
      const at = structuredClone(log);
      const events = filled(CLOCK, at);
      const read = readRun(events, { modules: [MODULES["payments"]!] });
      if (!read.ok)
        throw new Error(`a log of its own is refused: ${JSON.stringify(read)}`);
      const { director, document, takesOver } = now!;
      const commands: Json = director.decide(
        read.value ?? (read as Json).state,
        causeOf(events, cause),
      );
      const given = {
        workflow: document,
        takesOver,
        registry: REGISTRY,
        clock: CLOCK,
        log: at,
        cause,
      };
      calls.push({ subject: "sdk.workflow.decide", given });
      expected.push(JSON.parse(JSON.stringify({ commands })));
      for (const c of commands) {
        if (over) break;
        switch (c.type) {
          case "append": {
            add({ ...c.event, causationId: by });
            const e = c.event;
            if (e.kind === "timer.set") timers.set(e.data.timerId, e.data.at);
            if (e.kind === "timer.cleared") timers.delete(e.data.timerId);
            if (e.kind === "gate.opened") gates.add(e.data.gateId);
            if (isChange(e.data.gateId) && e.kind === "gate.opened") parked++;
            if (e.kind === "gate.cleared") gates.delete(e.data.gateId);
            if (isChange(e.data.gateId) && e.kind === "gate.cleared") wentOn++;
            if (e.kind === "child.spawned") kids.push(e.data.childRunId);
            break;
          }
          case "issue":
            add({
              kind: `intent.${c.port}.${c.op}`,
              data: { intentId: c.intentId, input: c.input },
            });
            intents.push({
              id: c.intentId,
              port: c.port,
              op: c.op,
              seq: log.length,
            });
            break;
          case "module":
            add({
              kind: c.kind,
              data: { intentId: c.intentId, input: c.data },
            });
            intents.push({
              id: c.intentId,
              port: "payments",
              op: "charge",
              mod: true,
              seq: log.length,
            });
            break;
          case "fail":
            if (c.error.code === "workflow-changed") denied++;
            over = true;
            break;
          case "complete":
            over = true;
        }
      }
    };
    step({ type: "started", at: "2026-11-24T10:00:01.000Z" }, "e1");
    // An executor names the director that decides, when it is another, before
    // it decides on what came.
    const come = (type: string, s: number) => {
      const other = g.pick(versions);
      if (other !== now && g.p(0.4)) {
        now = other;
        changed++;
        resolve("e" + s);
      }
      step({ type, seq: s }, "e" + s);
    };
    for (let t = 0; t < 18 && !over; t++) {
      const opts: (() => void)[] = [];
      for (const it of intents)
        opts.push(() => {
          intents.splice(intents.indexOf(it), 1);
          const ok = g.p(0.75);
          const out =
            it.port === "access"
              ? {
                  decision: g.p(0.7) ? "allow" : g.pick(["deny", "ask"]),
                  ...(g.p(0.3) ? { reason: "r" } : {}),
                }
              : it.port === "tools"
                ? { result: toolOutput(g) }
                : it.mod
                  ? { chargeId: "ch" }
                  : { receipt: { messageId: "m1", status: "queued" } };
          const s = add({
            kind: `outcome.${it.mod ? "payments:charge" : it.port + "." + it.op}`,
            data: {
              intentId: it.id,
              result: ok
                ? { ok: true, output: out }
                : { ok: false, error: failure(g) },
            },
            causationId: "e" + it.seq,
          });
          come("outcome", s);
        });
      for (const id of timers.keys())
        opts.push(() => {
          timers.delete(id);
          const s = add({
            kind: "input.timer",
            data: { inputId: "_timer-" + id, timerId: id },
          });
          come("input", s);
        });
      for (const id of gates)
        opts.push(() => {
          const s = add({
            kind: "input.answer",
            data: {
              inputId: "a" + ++nIn,
              gateId: id,
              answer: /^(approval|workflow-changed)-/.test(id)
                ? {
                    decision: g.p(0.7) ? "approved" : "denied",
                    ...(g.p(0.3) ? { reason: " no " } : {}),
                  }
                : g.pick([
                    { content: "Ship." },
                    { content: [{ type: "text", text: "t" }] },
                    { decision: "denied" },
                    { content: '{"a":1}' },
                    { decision: "approved" },
                  ]),
            },
          });
          come("input", s);
        });
      for (const k of kids)
        opts.push(() => {
          kids.splice(kids.indexOf(k), 1);
          const v = g.pick(VALS);
          const end = g.p(0.75)
            ? {
                status: "completed",
                ...(g.p(0.9)
                  ? {
                      output: {
                        ref:
                          typeof v === "string" && g.p(0.8)
                            ? "text:" + v
                            : "json:" + JSON.stringify(v),
                      },
                    }
                  : {}),
              }
            : g.p(0.7)
              ? { status: "failed", error: failure(g) }
              : { status: g.pick(["cancelled", "failed"]) };
          const s = add({
            kind: "input.childEnded",
            data: { inputId: "_child-" + fnv1a64(k), childRunId: k, end },
          });
          come("input", s);
        });
      if (g.p(0.3))
        opts.push(() => {
          const s = add({
            kind: "input.payments:receipt",
            data: {
              inputId: "i" + ++nIn,
              data: { chargeId: g.pick(["ch", "zz"]) },
            },
          });
          come("input", s);
        });
      if (g.p(0.03))
        opts.push(() => {
          const s = add({
            kind: "input.cancel",
            data: { inputId: "c" + ++nIn, reason: "stop", origin: "operator" },
          });
          come("input", s);
        });
      if (!opts.length) break;
      g.pick(opts)();
    }
  }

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
    `runs: ${done}, decisions ${calls.length}, changes of version ${changed}, parked ${parked}, of them left the gate ${wentOn}, failed with workflow-changed ${denied}`,
  );
}

await documents();
await decisions();
for (const problem of problems.slice(0, 10)) console.error(problem);
if (problems.length > 0) {
  console.error(`${problems.length} disagreements`);
  process.exit(1);
}
