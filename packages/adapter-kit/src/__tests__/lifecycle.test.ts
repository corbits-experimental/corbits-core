import { afterAll, expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { readJson, withLock, writeAtomic } from "../index.ts";

const root = await mkdtemp(join(tmpdir(), "adapter-kit-"));
afterAll(() => rm(root, { recursive: true, force: true }));

test("withLock serializes read-modify-write across callers", async () => {
  const dir = join(root, "lock");
  const path = join(dir, "n.json");
  const bump = () =>
    withLock(dir, "n.lock", async () => {
      const n = (await readJson<number>(path)) ?? 0;
      await sleep(1);
      await writeAtomic(path, JSON.stringify(n + 1));
    });
  await Promise.all(Array.from({ length: 10 }, bump));
  expect(await readJson<number>(path)).toBe(10);
});

test("waiters on a dead holder's lock break it once and hold it one at a time", async () => {
  const dir = join(root, "stale");
  await mkdir(dir, { recursive: true });
  const lock = join(dir, "n.lock");
  let holding = 0;
  let most = 0;
  const hold = () =>
    withLock(dir, "n.lock", async () => {
      holding += 1;
      most = Math.max(most, holding);
      await sleep(1);
      holding -= 1;
    });
  const round = async (): Promise<void> => {
    await writeFile(lock, "");
    const long = new Date(Date.now() - 60_000);
    await utimes(lock, long, long);
    await Promise.all(Array.from({ length: 32 }, hold));
  };
  await Array.from({ length: 10 }).reduce<Promise<void>>(
    (before) => before.then(round),
    Promise.resolve(),
  );
  expect(most).toBe(1);
});

// The kit is imported by adapters that never touch a database, so its graph
// must not load a driver: what loads is what survives type erasure.
test("the kit's import graph loads neither bun:sqlite nor postgres", async () => {
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  const bare = new Set<string>();
  const seen = new Set<string>();
  const visit = async (file: string): Promise<void> => {
    if (seen.has(file)) return;
    seen.add(file);
    const code = await readFile(file, "utf8");
    const imports = transpiler.scanImports(code).map(({ path }) => path);
    for (const path of imports) if (!path.startsWith(".")) bare.add(path);
    await Promise.all(
      imports
        .filter((path) => path.startsWith("."))
        .map((path) => visit(join(dirname(file), path))),
    );
  };
  await visit(join(import.meta.dir, "..", "index.ts"));
  expect(seen.size).toBeGreaterThan(10);
  expect(
    [...bare].filter((path) => /^(bun:sqlite|postgres)$/u.test(path)),
  ).toEqual([]);
});

test("a writeAtomic that fails leaves no file behind and throws the cause", async () => {
  const dir = join(root, "atomic");
  const taken = join(dir, "taken");
  await mkdir(join(taken, "inside"), { recursive: true });
  await expect(writeAtomic(taken, "text")).rejects.toThrow("rename");
  expect(await readdir(dir)).toEqual(["taken"]);
});
