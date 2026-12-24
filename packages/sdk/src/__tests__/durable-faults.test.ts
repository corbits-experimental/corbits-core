// Whether the durable rows would show a fault in an engine: each fault of
// durable-faults.ts is put into this one, and some row has to fail. A fault
// no row shows is one that another language's engine could have unseen; the
// answer to it is a row.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "bun:test";
import { subjectCases } from "@corbits-experimental/core-protocol/conformance";
import type { DURABLE_SUBJECTS } from "../internal/conformance/subjects-durable.ts";
import { ALL_FAULTS } from "./durable-faults-all.ts";
import type { Fault } from "./durable-faults.ts";

type Built = { readonly DURABLE_SUBJECTS: typeof DURABLE_SUBJECTS };

const SUBJECTS = new URL(
  "../internal/conformance/subjects-durable.ts",
  import.meta.url,
).pathname;
const dir = mkdtempSync(join(tmpdir(), "durable-faults-"));
afterAll(() => {
  rmSync(dir, { recursive: true });
});

// The engine and its interpreter as one module, with the fault in it. The
// packages it imports are the ones loaded already, so it alone is built.
async function built(fault: Fault): Promise<Built> {
  const name = `${fault.file}-${fault.name.replaceAll(/[^a-z]+/gu, "-")}`;
  const { success, logs } = await Bun.build({
    entrypoints: [SUBJECTS],
    target: "bun",
    outdir: dir,
    naming: `${name}.js`,
    plugins: [
      {
        name: "fault",
        setup(build) {
          build.onResolve({ filter: /^[@a-z]/u }, ({ path }) => ({
            path: Bun.resolveSync(path, import.meta.dir),
            external: true,
          }));
          const file = new RegExp(`/durable/${fault.file}\\.ts$`, "u");
          build.onLoad({ filter: file }, async ({ path }) => {
            const text = await Bun.file(path).text();
            if (text.split(fault.from).length !== 2) {
              throw new Error(`${path} holds the fault's place not once`);
            }
            const contents = text.replace(fault.from, () => fault.to);
            return { contents, loader: "ts" };
          });
        },
      },
    ],
  });
  if (!success) throw new Error(logs.join("\n"));
  return (await import(join(dir, `${name}.js`))) as Built;
}

// The engine the rows are asked of. The rows are read once, for all faults.
let engine: Built["DURABLE_SUBJECTS"] = {};
// What a fault that is no longer code of this engine throws: it would fail
// every row and show nothing.
let broken: unknown;

function judge(subject: string): (given: unknown) => unknown {
  return (given) => {
    try {
      const answer = engine[subject]!(given);
      return JSON.parse(JSON.stringify(answer)) as unknown;
    } catch (error) {
      if (error instanceof ReferenceError) broken = error;
      throw error;
    }
  };
}

const ROWS = subjectCases({
  "durable.run": judge("durable.run"),
  "durable.read": judge("durable.read"),
  "durable.step-name": judge("durable.step-name"),
}).flatMap((file) => file.cases);

// The first row from this one on that fails, by its name: the rest need not
// run once one has.
async function firstFailing(at = 0): Promise<string | undefined> {
  const row = ROWS[at];
  if (row === undefined) return undefined;
  try {
    await row.run();
  } catch {
    return row.name;
  }
  return firstFailing(at + 1);
}

async function shownBy(fault: Fault): Promise<string | undefined> {
  ({ DURABLE_SUBJECTS: engine } = await built(fault));
  broken = undefined;
  const row = await firstFailing();
  if (broken) throw broken;
  return row;
}

test("with no fault, every row passes", async () => {
  const [from, to] = ["class Book", "class Book"];
  const none = { file: "book", name: "none", from, to };
  expect(ROWS.length).toBeGreaterThan(100);
  expect(await shownBy(none)).toBeUndefined();
});

for (const fault of ALL_FAULTS) {
  test(`some row shows the fault: ${fault.name}`, async () => {
    expect(await shownBy(fault)).toBeString();
  });
}
