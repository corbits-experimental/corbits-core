import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveInside } from "../index.ts";

const freshDir = (): string =>
  realpathSync(mkdtempSync(join(tmpdir(), "kit-paths-")));

function fixture(): { root: string; outside: string } {
  const root = freshDir();
  const outside = freshDir();
  writeFileSync(join(outside, "secret"), "s");
  writeFileSync(join(root, "a.txt"), "a");
  mkdirSync(join(root, "sub"));
  symlinkSync(outside, join(root, "out"));
  symlinkSync(join(outside, "missing"), join(root, "dangling-out"));
  symlinkSync("a.txt", join(root, "alias"));
  symlinkSync("later.txt", join(root, "dangling-in"));
  symlinkSync("loop-b", join(root, "loop-a"));
  symlinkSync("loop-a", join(root, "loop-b"));
  return { root, outside };
}

const escape = (raw: string): string =>
  `path is outside the working directory: ${raw}`;

test("`resolveInside` resolves a path relative to `workdir` or absolute, inside it, to its real path, whether or not it exists [adapter.tools.path]", async () => {
  const { root } = fixture();
  const inside: Record<string, string> = {
    "": root,
    ".": root,
    [root]: root,
    "a.txt": join(root, "a.txt"),
    [join(root, "a.txt")]: join(root, "a.txt"),
    "sub/../a.txt": join(root, "a.txt"),
    "sub/new/deeper.txt": join(root, "sub/new/deeper.txt"),
    "..notes": join(root, "..notes"),
    alias: join(root, "a.txt"),
    "dangling-in": join(root, "later.txt"),
  };
  const raws = Object.keys(inside);
  const resolved = await Promise.all(
    raws.map((raw) => resolveInside(root, raw)),
  );
  expect(Object.fromEntries(raws.map((raw, i) => [raw, resolved[i]]))).toEqual(
    inside,
  );
});

test("`resolveInside` refuses a path that lies outside `workdir` once symlinks resolve, dangling ones included, as outside the working directory, whether or not it exists [adapter.tools.path.inside]", async () => {
  const { root, outside } = fixture();
  const escapes = [
    "..",
    "../x",
    "sub/../../x",
    join(outside, "secret"),
    join(outside, "missing"),
    "/etc/hosts",
    "out",
    "out/secret",
    "out/new",
    "dangling-out",
    "dangling-out/x",
  ];
  const refusals = await Promise.all(
    escapes.map((raw) =>
      resolveInside(root, raw).then(
        () => `allowed: ${raw}`,
        (error: unknown) => (error instanceof Error ? error.message : ""),
      ),
    ),
  );
  expect(refusals).toEqual(escapes.map((raw) => escape(raw)));
});

test("a symlink loop is refused", async () => {
  const { root } = fixture();
  await expect(resolveInside(root, "loop-a")).rejects.toThrow("ELOOP");
});
