import { expect, test } from "bun:test";
import { join } from "node:path";

// Each `// wrong TS..: why` in `wrong/` begins a stretch that ends at the next such line, or at `// right`: tsc refuses
// something in it, first with that code, and nothing outside of one.
const root = join(import.meta.dir, "../../..");
const refusals = async (): Promise<string[][]> => {
  const args = ["tsc", "-p", "tsconfig.wrong.json", "--pretty", "false"];
  const tsc = Bun.spawn(["bunx", ...args], { cwd: root, stdout: "pipe" });
  const text = await new Response(tsc.stdout).text();
  const line =
    /^src\/__tests__\/app\/wrong\/([\w.]+)\((\d+),\d+\): error (TS\d+)/gmu;
  return [...text.matchAll(line)].map(([, ...parts]) => parts);
};

test("what the types refuse, and where [port.module.checked-ports]", async () => {
  const all = await refusals();
  const names = ["tools.ts", "workflows.ts", "plans.ts"];
  const found = await Promise.all(
    names.map(async (name) => {
      const text = await Bun.file(join(import.meta.dir, "wrong", name)).text();
      const stretches: { wanted: string; first?: string }[] = [
        { wanted: "right" },
      ];
      for (const [i, line] of text.split("\n").entries()) {
        const [, wanted] = /^\s*\/\/ (right$|wrong TS\d+.*)/u.exec(line) ?? [];
        if (wanted !== undefined) stretches.push({ wanted });
        const here = stretches.at(-1);
        const code = all.find(
          ([file, at]) => file === name && Number(at) === i + 1,
        )?.[2];
        if (here && code !== undefined) here.first ??= code;
      }
      return stretches.map(({ wanted, first = "none" }) => ({
        wanted,
        is: first === "none" ? "right" : wanted.replace(/TS\d+/u, first),
      }));
    }),
  );
  const flat = found.flat();
  expect(flat.map((one) => one.is)).toEqual(flat.map((one) => one.wanted));
}, 60_000);
