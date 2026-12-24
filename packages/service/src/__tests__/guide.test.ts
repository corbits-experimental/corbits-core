import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

// GUIDE.md is one program: what a `ts` block says stays for the blocks after it, what a `ts try` block does is its own.
// It is here because its last parts need this package too. The two READMEs are held to the same.
const packages = join(import.meta.dir, "../../..");
const config = {
  extends: "../../../../sdk/tsconfig.wrong.json",
  compilerOptions: { rootDir: "../../../../.." },
  include: ["guide.ts"],
};

async function spoken(cmd: string[], cwd: string): Promise<string> {
  const child = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return (await child.exited) === 0 ? out : out + err;
}

// An object is printed over several lines, and the page has it on one.
const flat = (s: string): string => s.replaceAll(/[\s,]+/gu, " ").trim();

async function checked(page: string): Promise<void> {
  const text = await Bun.file(join(packages, page)).text();
  const blocks = [...text.matchAll(/^```ts( try)?\n([\s\S]*?)^```$/gmu)];
  const program = blocks.map(([, isTry, code = ""]) =>
    isTry ? `{\n${code}}\n` : code,
  );
  const dir = await mkdtemp(join(import.meta.dir, "guide-"));
  try {
    await Bun.write(join(dir, "guide.ts"), program.join("\n"));
    await Bun.write(join(dir, "tsconfig.json"), JSON.stringify(config));
    const tsc = ["bunx", "tsc", "-p", ".", "--pretty", "false"];
    expect(await spoken(tsc, dir)).toBe("");
    const wanted = [...text.matchAll(/^ *\/\/ -> (.*)$/gmu)].map(([, w]) => w);
    const said = await spoken([process.execPath, "guide.ts"], dir);
    expect(flat(said)).toBe(flat(wanted.join("\n")));
  } finally {
    await rm(dir, { recursive: true });
  }
}

test("the code of GUIDE.md type-checks, and prints what it says", async () => {
  await checked("sdk/GUIDE.md");
}, 60_000);

test("the code of README.md of core and of core-service type-checks, and prints what it says", async () => {
  await checked("sdk/README.md");
  await checked("service/README.md");
}, 60_000);
