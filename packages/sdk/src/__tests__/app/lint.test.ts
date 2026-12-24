// The lint rule: a generator helper that is called and never run.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dir, "../../..");
const HELPER = "function* ship(flow) { yield* flow.now(); return { t: 1 }; }";
const refused = [
  "ship(flow);",
  "const { t } = ship(flow); console.log(t);",
  "yield ship(flow);",
  "console.log(ship(flow).t);",
  "return ship(flow);",
];
const fine = [
  "yield* ship(flow);",
  "return yield* ship(flow);",
  "const one = ship(flow); yield* one;",
  "yield* flow.all([1, 2].map(() => ship(flow)));",
  "yield* flow.race({ a: ship(flow) });",
];

test("it finds a helper nobody runs, and lets the others be", async () => {
  const dir = await mkdtemp(join(root, ".lint-"));
  try {
    const plugin = join(root, "src/lint.cjs");
    const rules = { "core/yield-star": "error" };
    await Bun.write(
      join(dir, "lint.json"),
      JSON.stringify({ jsPlugins: [plugin], rules, categories: {} }),
    );
    const bodies = [...refused, ...fine];
    const text = [
      HELPER,
      ...bodies.map((body, i) => `export function* f${i}(flow) { ${body} }`),
    ];
    await Bun.write(join(dir, "helpers.js"), text.join("\n"));
    const oxlint = Bun.spawn(
      ["bunx", "oxlint", "-c", "lint.json", "helpers.js", "-f", "unix"],
      { cwd: dir, stdout: "pipe" },
    );
    const said = await new Response(oxlint.stdout).text();
    const lines = [...said.matchAll(/^helpers\.js:(\d+):.*yield-star/gmu)];
    const found = lines.map(([, line]) => bodies[Number(line) - 2]);
    expect(found.toSorted()).toEqual(refused.toSorted());
  } finally {
    await rm(dir, { recursive: true });
  }
}, 30_000);
