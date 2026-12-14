// Every example runs as a reader would run it
// (`bun examples/NN-chapter/NN-slug.ts` from the repository root, with no
// provider key set), exits 0, writes nothing to stderr, and prints what its
// `console.log(...); // <json>` comments say it prints. A companion
// (`NN-slug.<role>.ts` beside it) is what its example runs, not an example.

import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import {
  expectedOutput,
  outputMismatch,
} from "@corbits-experimental/core-tests-support";

const root = join(import.meta.dir, "..", "..", "..");
const dir = join(root, "examples");
const CHAPTER = /^\d\d-[a-z0-9-]+$/u;
const EXAMPLE = /^\d\d-[a-z0-9-]+\/(\d\d-[a-z0-9-]+)\.ts$/u;
const COMPANION = /^(\d\d-[a-z0-9-]+\/\d\d-[a-z0-9-]+)\.[a-z]+\.ts$/u;

// The TypeScript files of examples/ and of each chapter folder in it, as
// paths relative to examples/.
const chapters = readdirSync(dir).filter(
  (name) => CHAPTER.test(name) && statSync(join(dir, name)).isDirectory(),
);
const files = [
  ...readdirSync(dir).filter((name) => name.endsWith(".ts")),
  ...chapters.flatMap((chapter) =>
    readdirSync(join(dir, chapter))
      .filter((name) => name.endsWith(".ts"))
      .map((name) => `${chapter}/${name}`),
  ),
];
const examples = files.filter((name) => EXAMPLE.test(name)).toSorted();

interface Ran {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

// A provider key in the caller's environment would send an example such as
// 01-agents/08-a-real-provider to a real model, spending money and printing
// what no comment checks: every example runs as on a machine with none.
const PROVIDER_KEY = /_API_KEY$/u;
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !PROVIDER_KEY.test(name)),
);

// The examples run side by side, as many at once as there are cores, so the
// suite takes about as long as its slowest few.
let slots = availableParallelism();
const queue: (() => void)[] = [];
async function run(name: string): Promise<Ran> {
  if (slots === 0) {
    await new Promise<void>((resolve) => {
      queue.push(resolve);
    });
  }
  slots -= 1;
  try {
    const child = Bun.spawn(["bun", join("examples", name)], {
      cwd: root,
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { exitCode, stdout, stderr };
  } finally {
    slots += 1;
    queue.shift()?.();
  }
}
const runs = new Map(examples.map((name) => [name, run(name)]));

test("every file in examples/ is an example in a chapter or its companion", () => {
  const stems = new Set(examples.map((name) => name.slice(0, -".ts".length)));
  const strays = files.filter((name) => {
    const companion = COMPANION.exec(name)?.[1];
    return !EXAMPLE.test(name) && !(companion && stems.has(companion));
  });
  expect(strays).toEqual([]);
});

test("examples/README.md lists every example", () => {
  const index = readFileSync(join(dir, "README.md"), "utf8");
  expect(examples.filter((name) => !index.includes(`(${name})`))).toEqual([]);
});

// Why the example fails, or undefined when it passes.
function failureOf(source: string, ran: Ran): string | undefined {
  if (expectedOutput(source).length === 0) {
    return "has no console.log(...); // <expected> line to check";
  }
  if (ran.exitCode !== 0) {
    return `exited ${String(ran.exitCode)}: ${ran.stderr}`;
  }
  if (ran.stderr !== "") return `wrote to stderr: ${ran.stderr}`;
  return outputMismatch(source, ran.stdout);
}

for (const [name, ran] of runs) {
  test(`examples/${name}`, async () => {
    const source = readFileSync(join(dir, name), "utf8");
    const failure = failureOf(source, await ran);
    expect(failure === undefined ? "ok" : `examples/${name} ${failure}`).toBe(
      "ok",
    );
  });
}
