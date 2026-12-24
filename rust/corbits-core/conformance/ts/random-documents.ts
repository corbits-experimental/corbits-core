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
// Those whose functions are `ANSWERS`. A calm one reads little of what its
// steps made, so few of its runs end soon for want of a value.
export function documentsOf(ANSWERS: readonly string[]): {
  gen: (g: R, calm?: boolean) => Json;
  mutate: (g: R, document: Json) => Json;
} {
  function gen(g: R, calm = false): any {
    const n = 1 + g.int(5);
    const ids = [...IDS].sort(() => g.r() - 0.5).slice(0, n);
    const steps: any = {};
    const kinds: any = {};
    const errs = new Set<string>();
    const routed: Record<string, string> = {};
    const sel = (d: string[], depth = 0): any => {
      if (calm && g.p(0.8)) return { literal: g.pick(VALS) };
      const k = g.int(depth > 2 ? 5 : 12);
      const path = () =>
        d.length && g.p(0.75)
          ? `steps.${g.pick(d)}.${g.p(0.88) ? "output" : g.pick(["input", "error"])}${g.pick(TAILS)}`
          : "input" + g.pick(TAILS);
      if (k < 4) return { from: path() };
      if (k < 5) return { literal: g.pick(VALS) };
      if (k < 7)
        return {
          object: Object.fromEntries(
            Array.from({ length: g.int(4) }, () => [
              g.pick([
                "b",
                "a",
                "10",
                "9",
                "é",
                "\uE000",
                "\u{10000}",
                "input",
              ]),
              sel(d, depth + 1),
            ]),
          ),
        };
      if (k < 8)
        return {
          list: Array.from({ length: g.int(3) }, () => sel(d, depth + 1)),
        };
      if (k < 10)
        return {
          firstOf: Array.from({ length: 1 + g.int(3) }, () =>
            sel(d, depth + 1),
          ),
        };
      if (k < 11) return { equals: [sel(d, depth + 1), sel(d, depth + 1)] };
      return {
        merge: Array.from({ length: g.int(3) }, () => sel(d, depth + 1)),
      };
    };
    const cond = (d: string[]): any => {
      if (calm && g.p(0.8)) return { literal: true };
      const races = d.filter((x) => kinds[x] === "race");
      if (races.length && g.p(0.6))
        return {
          equals: [
            { from: `steps.${g.pick(races)}.output.winner` },
            { literal: g.pick(["p", "q"]) },
          ],
        };
      if (d.length && g.p(0.6))
        return {
          equals: [
            { from: `steps.${g.pick(d)}.output` },
            { literal: g.pick(VALS) },
          ],
        };
      return g.p(0.5)
        ? { equals: [{ from: "input.a" }, { literal: g.pick([1, 2]) }] }
        : g.p(0.5)
          ? { literal: g.p(0.8) }
          : sel(d);
    };
    const retry = () =>
      g.p(0.25)
        ? { retry: { attempts: 1 + g.int(3), backoffMs: g.int(3) * 50 } }
        : {};
    const tm = () => (g.p(0.2) ? { timeoutMs: 1000 * (1 + g.int(5)) } : {});
    const placed = (d: string[]) => ({
      ...(g.p(0.2)
        ? { pool: "gpu" }
        : g.p(0.1)
          ? { pool: sel(d), ...(g.p(0.5) ? { pools: ["eu", "x"] } : {}) }
          : {}),
      ...(g.p(0.15) ? { scheduleToStartMs: 500 } : {}),
    });
    const dir = (d: string[]) =>
      g.p(0.8)
        ? g.pick(["editor", "free"])
        : {
            ref: g.p(0.5) ? { from: "input" } : sel(d),
            ...(g.p(0.5) ? { refs: ["x", "editor"] } : {}),
          };
    const act = (d: string[], from: string[]): any => {
      const k = g.pick(from);
      switch (k) {
        case "run":
          return { run: dir(d), ...placed(d), ...retry(), ...tm() };
        case "tool":
          return { tool: g.pick(["h", "ask"]), ...retry(), ...tm() };
        case "call":
          return { call: "payments:charge", ...retry(), ...tm() };
        case "send":
          return {
            send: "pat",
            ...(g.p(0.5) ? { subject: "S" } : {}),
            ...retry(),
            ...tm(),
          };
        case "receive":
          return {
            receive: "payments:receipt",
            ...(g.p(0.5) ? { where: g.pick(ANSWERS) } : {}),
            ...tm(),
          };
        case "compute":
          return { compute: g.pick(ANSWERS), ...tm() };
        case "loop":
          return {
            loop: dir(d),
            ...placed(d),
            while: g.pick(ANSWERS),
            ...(g.p(0.5) ? { carry: g.pick(ANSWERS) } : {}),
            maxIterations: 1 + g.int(3),
            ...tm(),
          };
        case "wait":
          return {
            wait: g.p(0.7)
              ? { forMs: 1 + g.int(5000) }
              : {
                  until: {
                    literal: g.pick([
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
                    ]),
                  },
                },
            ...tm(),
          };
        case "map":
          return {
            map: act(d, [
              "run",
              "tool",
              "call",
              "send",
              "compute",
              "loop",
              "wait",
              "receive",
            ]),
            ...(g.p(0.4) ? { concurrency: 1 + g.int(2) } : {}),
            ...(g.p(0.4) ? { tolerate: g.int(3) } : {}),
            ...tm(),
          };
        default:
          return {
            race: {
              q: act(d, ["run", "tool", "receive", "loop", "wait"]),
              p: act(d, ["run", "tool", "receive", "loop", "wait"]),
              ...(g.p(0.2) ? { "0": act(d, ["wait", "tool"]) } : {}),
            },
          };
      }
    };
    const all = [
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
    ids.forEach((id, i) => {
      const d = ids.slice(0, i);
      const s = act(d, all);
      kinds[id] = Object.keys(s).find((k) => all.includes(k));
      if (d.length && g.p(0.4))
        s.after = [
          ...new Set(Array.from({ length: 1 + g.int(2) }, () => g.pick(d))),
        ];
      if (kinds[id] === "map")
        s.input = g.p(0.7)
          ? { literal: g.pick([[1, 2], ["x", "y", null], [], [{ a: 1 }]]) }
          : { from: "input.list" };
      else if (kinds[id] === "call")
        s.input = g.p(0.8) ? { object: { amount: { literal: 5 } } } : sel(d);
      else if (g.p(0.6) || (s.after?.length ?? 0) > 1) s.input = sel(d);
      if (g.p(0.25)) s.when = cond(d);
      if (i + 1 < ids.length && g.p(0.25)) {
        const to = ids[i + 1]!;
        if (!routed[to]) {
          routed[to] = id;
          s[g.p(0.6) ? "onFailure" : "compensate"] = to;
          errs.add(id);
        }
      }
      steps[id] = s;
    });
    for (const [to, id] of Object.entries(routed))
      if (g.p(0.7) && steps[to]) {
        steps[to].input = g.p(0.6)
          ? { from: `steps.${id}.error` }
          : { object: { m: { from: `steps.${id}.error.message` } } };
        if (steps[to].map)
          steps[to].input = { list: [{ from: `steps.${id}.error` }] };
      }
    const keys = Object.keys(steps).sort(() => g.r() - 0.5);
    const doc: any = {
      id: g.pick(["w", "shop/order"]),
      steps: Object.fromEntries(keys.map((k) => [k, steps[k]])),
    };
    if (g.p(0.2)) doc.tools = ["h", "ask"];
    if (g.p(0.5))
      doc.output = g.p(0.6)
        ? {
            firstOf: [
              ...ids.map((i) => ({ from: `steps.${i}.output` })),
              { literal: null },
            ],
          }
        : sel(ids);
    return doc;
  }
  // one structural mutation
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

  return { gen, mutate };
}
