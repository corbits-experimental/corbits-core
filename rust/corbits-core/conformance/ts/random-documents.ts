// oxlint-disable
// (Random JSON, whose types nobody knows: the rules for the packages' code
// are not meant for it.)

// Workflow documents made at random, most of which load, and small wounds to
// one, most of which do not.

export type Json = any;

export function rng(seed: number) {
  let a = seed >>> 0;
  const r = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    r,
    int: (n: number) => Math.floor(r() * n),
    pick: <T>(l: readonly T[]): T => l[Math.floor(r() * l.length)]!,
    p: (x: number) => r() < x,
  };
}
export type R = ReturnType<typeof rng>;
const IDS = ["a", "b", "c", "d-1", "e_f", "10", "9", "Z", "x-y"];
export const VALS: Json[] = [
  null,
  true,
  false,
  0,
  1,
  -1.5,
  "",
  "x",
  "true",
  "42",
  [],
  [1, 2],
  ["x", null],
  {},
  { b: 2, a: 1 },
  { a: { b: [1, { c: 2 }] } },
  "é\u{1F600}",
  { "\u{10000}": 1, "\uE000": 2 },
  1e21,
  9007199254740993,
  0.1,
  { 10: "t", 9: "n", z: 1 },
];
const TAILS = [
  "",
  "",
  "",
  ".a",
  ".b",
  "[0]",
  ".a.b[1].c",
  ".winner",
  ".output",
  ".iterations",
  ".chargeId",
  ".message",
  ".code",
];
// Every kind of step, as often as one is drawn.
const KINDS = [
  "run",
  "run",
  "tool",
  "tool",
  "tool",
  "call",
  "send",
  "receive",
  "compute",
  "compute",
  "map",
  "map",
  "loop",
  "wait",
  "race",
];
const RACING = ["run", "tool", "receive", "loop", "wait"];
const KEYS = ["b", "a", "10", "9", "é", "\uE000", "\u{10000}", "input"];
const TIMES = [
  "2026-12-01T00:00:00Z",
  "2020-01-01T00:00:00Z",
  "2026-12-01T00:00:00.123Z",
  "2026-12-01T24:00:00Z",
  "2026-02-30T00:00:00Z",
  "2026-12-01T00:00:00+02:00",
  "2026-12-01T00:00:00",
  "2026-12-01",
  "42",
  42,
];

// Draws one document. `d` is always the ids of the steps before the one
// drawn, which are those it may read.
class Writer {
  // What kind each step drawn so far is.
  private readonly kinds: Record<string, string> = {};

  constructor(
    private readonly g: R,
    private readonly calm: boolean,
    private readonly answers: readonly string[],
  ) {}

  // Where a value is read from.
  private path(d: string[]): string {
    const { g } = this;
    if (!d.length || !g.p(0.75)) return "input" + g.pick(TAILS);
    const id = g.pick(d);
    const part = g.p(0.88) ? "output" : g.pick(["input", "error"]);
    return `steps.${id}.${part}${g.pick(TAILS)}`;
  }

  private several(n: number, one: () => Json): Json[] {
    return Array.from({ length: n }, one);
  }

  selector(d: string[], depth = 0): Json {
    const { g } = this;
    if (this.calm && g.p(0.8)) return { literal: g.pick(VALS) };
    const inner = () => this.selector(d, depth + 1);
    const k = g.int(depth > 2 ? 5 : 12);
    if (k < 4) return { from: this.path(d) };
    if (k < 5) return { literal: g.pick(VALS) };
    if (k < 7) {
      const entries = this.several(g.int(4), () => [g.pick(KEYS), inner()]);
      return { object: Object.fromEntries(entries as [string, Json][]) };
    }
    if (k < 8) return { list: this.several(g.int(3), inner) };
    if (k < 10) return { firstOf: this.several(1 + g.int(3), inner) };
    if (k < 11) return { equals: [inner(), inner()] };
    return { merge: this.several(g.int(3), inner) };
  }

  private condition(d: string[]): Json {
    const { g } = this;
    if (this.calm && g.p(0.8)) return { literal: true };
    const same = (from: string, literals: Json[]) => ({
      equals: [{ from }, { literal: g.pick(literals) }],
    });
    const races = d.filter((id) => this.kinds[id] === "race");
    if (races.length && g.p(0.6))
      return same(`steps.${g.pick(races)}.output.winner`, ["p", "q"]);
    if (d.length && g.p(0.6)) return same(`steps.${g.pick(d)}.output`, VALS);
    if (g.p(0.5)) return same("input.a", [1, 2]);
    return g.p(0.5) ? { literal: g.p(0.8) } : this.selector(d);
  }

  private retry(): Json {
    const { g } = this;
    if (!g.p(0.25)) return {};
    return { retry: { attempts: 1 + g.int(3), backoffMs: g.int(3) * 50 } };
  }

  private timeout(): Json {
    const { g } = this;
    return g.p(0.2) ? { timeoutMs: 1000 * (1 + g.int(5)) } : {};
  }

  private pool(d: string[]): Json {
    const { g } = this;
    if (g.p(0.2)) return { pool: "gpu" };
    if (!g.p(0.1)) return {};
    return {
      pool: this.selector(d),
      ...(g.p(0.5) ? { pools: ["eu", "x"] } : {}),
    };
  }

  // Where a child run is to run.
  private placed(d: string[]): Json {
    const pool = this.pool(d);
    return { ...pool, ...(this.g.p(0.15) ? { scheduleToStartMs: 500 } : {}) };
  }

  private director(d: string[]): Json {
    const { g } = this;
    if (g.p(0.8)) return g.pick(["editor", "free"]);
    return {
      ref: g.p(0.5) ? { from: "input" } : this.selector(d),
      ...(g.p(0.5) ? { refs: ["x", "editor"] } : {}),
    };
  }

  // What a step of each kind does. The keys of each are drawn in the order
  // they are written.
  private readonly acts: Record<string, (d: string[]) => Json> = {
    run: (d) => ({
      run: this.director(d),
      ...this.placed(d),
      ...this.retry(),
      ...this.timeout(),
    }),
    tool: () => ({
      tool: this.g.pick(["h", "ask"]),
      ...this.retry(),
      ...this.timeout(),
    }),
    call: () => ({
      call: "payments:charge",
      ...this.retry(),
      ...this.timeout(),
    }),
    send: () => ({
      send: "pat",
      ...(this.g.p(0.5) ? { subject: "S" } : {}),
      ...this.retry(),
      ...this.timeout(),
    }),
    receive: () => ({
      receive: "payments:receipt",
      ...(this.g.p(0.5) ? { where: this.g.pick(this.answers) } : {}),
      ...this.timeout(),
    }),
    compute: () => ({
      compute: this.g.pick(this.answers),
      ...this.timeout(),
    }),
    loop: (d) => ({
      loop: this.director(d),
      ...this.placed(d),
      while: this.g.pick(this.answers),
      ...(this.g.p(0.5) ? { carry: this.g.pick(this.answers) } : {}),
      maxIterations: 1 + this.g.int(3),
      ...this.timeout(),
    }),
    wait: () => ({
      wait: this.g.p(0.7)
        ? { forMs: 1 + this.g.int(5000) }
        : { until: { literal: this.g.pick(TIMES) } },
      ...this.timeout(),
    }),
    map: (d) => ({
      map: this.act(d, [
        "run",
        "tool",
        "call",
        "send",
        "compute",
        "loop",
        "wait",
        "receive",
      ]),
      ...(this.g.p(0.4) ? { concurrency: 1 + this.g.int(2) } : {}),
      ...(this.g.p(0.4) ? { tolerate: this.g.int(3) } : {}),
      ...this.timeout(),
    }),
    race: (d) => ({
      race: {
        q: this.act(d, RACING),
        p: this.act(d, RACING),
        ...(this.g.p(0.2) ? { "0": this.act(d, ["wait", "tool"]) } : {}),
      },
    }),
  };

  private act(d: string[], kinds: string[]): Json {
    return this.acts[this.g.pick(kinds)]!(d);
  }

  private input(d: string[], kind: string, after: string[]): Json {
    const { g } = this;
    if (kind === "map")
      return g.p(0.7)
        ? { literal: g.pick([[1, 2], ["x", "y", null], [], [{ a: 1 }]]) }
        : { from: "input.list" };
    if (kind === "call")
      return g.p(0.8)
        ? { object: { amount: { literal: 5 } } }
        : this.selector(d);
    // A step after several others must say what it reads.
    return g.p(0.6) || after.length > 1 ? this.selector(d) : undefined;
  }

  // The step `id`, and where what went wrong with it goes: to `next`, now
  // and then, when nothing leads there yet.
  step(d: string[], id: string, next: string | undefined): Json {
    const { g } = this;
    const s = this.act(d, KINDS);
    const kind = Object.keys(s).find((k) => KINDS.includes(k))!;
    this.kinds[id] = kind;
    if (d.length && g.p(0.4))
      s.after = [...new Set(this.several(1 + g.int(2), () => g.pick(d)))];
    const input = this.input(d, kind, s.after ?? []);
    if (input !== undefined) s.input = input;
    if (g.p(0.25)) s.when = this.condition(d);
    if (next !== undefined && g.p(0.25))
      s[g.p(0.6) ? "onFailure" : "compensate"] = next;
    return s;
  }

  // What a step that others fail into reads: the error of `id`.
  inputOfFailure(id: string, isMap: boolean): Json {
    const whole = { from: `steps.${id}.error` };
    const input = this.g.p(0.6)
      ? whole
      : { object: { m: { from: `steps.${id}.error.message` } } };
    return isMap ? { list: [whole] } : input;
  }
}

// Those whose functions are `ANSWERS`. A calm one reads little of what its
// steps made, so few of its runs end soon for want of a value.
export function documentsOf(ANSWERS: readonly string[]): {
  gen: (g: R, calm?: boolean) => Json;
  mutate: (g: R, document: Json) => Json;
} {
  function gen(g: R, calm = false): Json {
    const writer = new Writer(g, calm, ANSWERS);
    const n = 1 + g.int(5);
    const ids = [...IDS].sort(() => g.r() - 0.5).slice(0, n);
    const steps: Record<string, Json> = {};
    // The step that leads to each when it fails: only the one before it can.
    const routed: Record<string, string> = {};
    ids.forEach((id, i) => {
      const next = ids[i + 1];
      const step = writer.step(ids.slice(0, i), id, next);
      if (step.onFailure ?? step.compensate) routed[next!] = id;
      steps[id] = step;
    });
    for (const [to, id] of Object.entries(routed))
      if (g.p(0.7))
        steps[to].input = writer.inputOfFailure(
          id,
          steps[to].map !== undefined,
        );
    const keys = Object.keys(steps).sort(() => g.r() - 0.5);
    const doc: Json = {
      id: g.pick(["w", "shop/order"]),
      steps: Object.fromEntries(keys.map((k) => [k, steps[k]])),
    };
    if (g.p(0.2)) doc.tools = ["h", "ask"];
    if (g.p(0.5)) doc.output = output(g, writer, ids);
    return doc;
  }

  return { gen, mutate };
}

function output(g: R, writer: Writer, ids: string[]): Json {
  if (!g.p(0.6)) return writer.selector(ids);
  const outputs = ids.map((id) => ({ from: `steps.${id}.output` }));
  return { firstOf: [...outputs, { literal: null }] };
}

// One structural mutation.
function mutate(g: R, doc: any): any {
  const d = structuredClone(doc);
  const spots: [any, string][] = [];
  const walk = (o: any) => {
    if (o && typeof o === "object")
      for (const k of Object.keys(o)) {
        spots.push([o, k]);
        walk(o[k]);
      }
  };
  walk(d);
  if (spots.length === 0) return d;
  const [o, k] = g.pick(spots);
  const v = o[k];
  switch (g.int(9)) {
    case 0:
      if (Array.isArray(o)) o.splice(Number(k), 1);
      else delete o[k];
      break;
    case 1:
      o[k] = g.pick([
        null,
        "",
        0,
        -1,
        1.5,
        [],
        {},
        true,
        "a",
        "input",
        { from: "input" },
        { literal: 1 },
      ]);
      break;
    case 2:
      if (!Array.isArray(o)) {
        delete o[k];
        o[k + "x"] = v;
      }
      break;
    case 3: {
      const [o2, k2] = g.pick(spots);
      const t = o2[k2];
      if (typeof t !== "object") {
        o[k] = t;
      }
      break;
    }
    case 4:
      if (typeof v === "string")
        o[k] = g.pick([
          v + ".x",
          v + "[0]",
          v.replace("steps.", "step."),
          v.replace("output", "outputs"),
          v + ".",
          v + " ",
          v.toUpperCase(),
          "steps." + v,
        ]);
      break;
    case 5:
      if (typeof v === "number") o[k] = g.pick([0, -1, 0.5, v + 1]);
      break;
    case 6: {
      const s = d.steps && Object.keys(d.steps);
      if (s?.length) {
        const t = d.steps[g.pick(s)];
        if (t && typeof t === "object")
          t[
            g.pick([
              "after",
              "when",
              "input",
              "onFailure",
              "compensate",
              "timeoutMs",
              "retry",
              "pools",
              "refs",
              "where",
              "subject",
              "note",
            ])
          ] = g.pick([
            [g.pick(s)],
            g.pick(s),
            { from: `steps.${g.pick(s)}.output` },
            5,
            { attempts: 2, backoffMs: 5 },
            ["x"],
          ]);
      }
      break;
    }
    case 7: {
      const [o2, k2] = g.pick(spots);
      const t = o2[k2];
      if (JSON.stringify(t ?? 0).length < 300) o[k] = structuredClone(t);
      break;
    }
    default:
      if (Array.isArray(o)) o.push(structuredClone(v));
      else
        o[
          g.pick(["after", "input", "map", "race", "tool", "from", "literal"])
        ] = structuredClone(v);
  }
  return d;
}
