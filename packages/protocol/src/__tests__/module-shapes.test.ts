import { expect, test } from "bun:test";
import { type } from "arktype";
import { allowedBy } from "./json-schema-oracle.ts";
import {
  type Director,
  type Event,
  codePoints,
  defineModule,
  inputProblem,
  moduleFold,
  moduleSchema,
  receivedOf,
  runState,
} from "../index.ts";

// A module's shapes mean what their JSON Schemas say.

const notes = defineModule({
  name: "notes",
  inputs: { noted: type({ "text?": "string" }) },
});
const director: Director = {
  ref: "d",
  hash: "h",
  modules: [notes],
  decide: () => [],
};

const live = runState.fold([]);

test("a module input wanting an object with no required key refuses an array [module.value.object-not-array]", () => {
  const input = notes.inputs.noted([] as never, { id: "1" });
  expect(inputProblem(director, input, live)).toMatchObject({
    code: "invalid-input",
  });
  const fits = notes.inputs.noted({ text: "x" }, { id: "2" });
  expect(inputProblem(director, fits, live)).toBeUndefined();
});

test("an array is refused for an object nested anywhere in a module's shape [module.value.object-not-array]", () => {
  const forms = defineModule({
    name: "forms",
    inputs: {
      filled: type({ fields: type({ "label?": "string" }).array() }),
    },
  });
  const by = { ...director, modules: [forms] };
  const nested = forms.inputs.filled({ fields: [[]] } as never, { id: "1" });
  expect(inputProblem(by, nested, live)?.message).toContain(
    "an object, not an array",
  );
  const fits = forms.inputs.filled({ fields: [{}] }, { id: "2" });
  expect(inputProblem(by, fits, live)).toBeUndefined();
});

test("a pattern that is legal only without the u flag still checks its input", () => {
  const pat = defineModule({
    name: "pat",
    // `\-` outside a class is legal only without the u flag: the check
    // runs a shape's pattern with the flags the shape gave it.
    inputs: { ping: type({ s: "/^a\\-b$/" }) },
  });
  const by = { ...director, modules: [pat] };
  expect(
    inputProblem(by, pat.inputs.ping({ s: "a-b" }, { id: "1" }), live),
  ).toBeUndefined();
  expect(
    inputProblem(by, pat.inputs.ping({ s: "ab" } as never, { id: "2" }), live),
  ).toMatchObject({ code: "invalid-input" });
});

test("a shape with a default is refused, as its JSON Schema cannot fill it in [module.define.throws#default]", () => {
  expect(() =>
    defineModule({
      name: "defaults",
      inputs: { set: type({ level: "number = 1" }) },
    }),
  ).toThrow("inputs.set has a default");
});

test("`defineModule` throws for a name used twice across events, ops and inputs [module.define.throws#name-twice]", () => {
  const noted = type({ text: "string" });
  expect(() =>
    defineModule({ name: "twice", events: { noted }, inputs: { noted } }),
  ).toThrow(
    "defineModule twice: noted names two of its events, ops and inputs",
  );
});

test("`defineModule` throws for a shape with no JSON Schema [module.define.throws#no-schema]", () => {
  expect(() =>
    defineModule({ name: "dated", events: { at: type({ at: "Date" }) } }),
  ).toThrow("defineModule dated: events.at has no JSON Schema");
});

test("a module's own shape says what it takes: one that rejects undeclared keys refuses an input with one, and one that does not takes it [format.open.module-shapes]", () => {
  const open = type({ text: "string" });
  const closed = type({ "+": "reject", text: "string" });
  const forms = defineModule({ name: "forms", inputs: { open, closed } });
  const by = { ...director, modules: [forms] };
  const extra = { text: "x", more: 1 };
  const taken = forms.inputs.open(extra, { id: "1" });
  expect(inputProblem(by, taken, live)).toBeUndefined();
  const refused = forms.inputs.closed(extra as never, { id: "2" });
  expect(inputProblem(by, refused, live)).toMatchObject({
    code: "invalid-input",
  });
});

test("a shape bounding a string's length is refused, as JSON Schema counts it otherwise [module.define.throws#length]", () => {
  expect(() =>
    defineModule({
      name: "short",
      events: { named: type({ name: "string <= 8" }) },
    }),
  ).toThrow(
    "events.named bounds a string's length in UTF-16 units, which its JSON Schema counts in code points: bound it with codePoints(min, max)",
  );
});

test("`codePoints(min, max)` bounds a module string's length in code points and is published as `minLength` and `maxLength`, so its check and its schema agree [module.code-points]", () => {
  const short = defineModule({
    name: "short",
    inputs: { named: type({ name: codePoints(1, 8) }) },
  });
  const by = { ...director, modules: [short] };
  const schema = moduleSchema(short).inputs.named;
  expect(schema).toMatchObject({
    properties: { name: { type: "string", minLength: 1, maxLength: 8 } },
  });
  const verdicts = ["🙂".repeat(8), "🙂".repeat(9), "a\rb", ""].map((name) => {
    const input = short.inputs.named({ name }, { id: "1" });
    const shape = inputProblem(by, input, live) === undefined;
    return [shape, allowedBy(schema as object, { name })];
  });
  expect(verdicts).toEqual([
    [true, true],
    [false, false],
    [true, true],
    [false, false],
  ]);
});

const object = (key: string, of: string) => ({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: { [key]: { type: of } },
  required: [key],
});

test("a module's shapes are schemas, each converted to a draft 2020-12 JSON Schema by `moduleSchema`, and an op is `{ input; output; idempotent? }` [module.schema][module.define.shapes]", () => {
  const payments = defineModule({
    name: "payments",
    version: 2,
    events: { noted: type({ text: "string" }) },
    ops: {
      charge: {
        input: type({ amount: "number" }),
        output: type({ chargeId: "string" }),
      },
    },
    inputs: { settled: type({ paid: "boolean" }) },
  });
  expect(moduleSchema(payments)).toEqual({
    name: "payments",
    version: 2,
    events: { noted: object("text", "string") },
    ops: {
      charge: {
        input: object("amount", "number"),
        output: object("chargeId", "string"),
      },
    },
    inputs: { settled: object("paid", "boolean") },
  });
});

// Quadratic folding of 60,000 inputs takes seconds; linear, milliseconds.
test("`fold` takes time linear in the events, and adding to an `IdSet` takes constant time however many ids the run holds [view.fold.linear][view.ids.constant-time]", () => {
  const count = 60_000;
  const at = "2026-11-24T10:00:00.000Z";
  const actor = { executorId: "x", lease: 1 };
  const head = [
    {
      kind: "run.started",
      data: { directorRef: "d", trigger: { type: "t", payload: null } },
    },
    {
      kind: "director.resolved",
      causationId: "e1",
      data: {
        directorRef: "d",
        directorHash: "h",
        modules: [{ name: "notes", version: 1 }],
      },
    },
  ];
  const inputs = Array.from({ length: count }, (_, i) => ({
    kind: "input.notes:noted",
    data: { inputId: `notes:${String(i)}`, data: { text: "x" } },
  }));
  const events = [...head, ...inputs].map(
    (event, i) =>
      Object.assign(
        { v: 1, runId: "r", seq: i + 1, id: `e${String(i + 1)}`, at, actor },
        event,
      ) as Event,
  );
  const began = performance.now();
  const state = moduleFold([notes]).fold(events);
  expect(performance.now() - began).toBeLessThan(1_500);
  expect(notes.read(state).noted).toHaveLength(count);
  expect(receivedOf(state, notes)).toHaveLength(count);
});
