import { expect, test } from "bun:test";
import { join } from "node:path";

const flat = (s: string): string => s.replaceAll(/[\s,]+/gu, " ").trim();

test("the shop of the proposal prints what it says, and warns of nothing", async () => {
  const file = join(import.meta.dir, "programs/proposal.ts");
  const text = await Bun.file(file).text();
  const wanted = [...text.matchAll(/^ *\/\/ -> (.*)$/gmu)].map(([, w]) => w);
  const child = Bun.spawn([process.execPath, file], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(err).toBe("");
  expect(await child.exited).toBe(0);
  expect(flat(out)).toBe(flat(wanted.join("\n")));
}, 60_000);
