import { afterAll, expect, test } from "bun:test";
import { existsSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GrantRef, ToolCall } from "@corbits-experimental/core-protocol";
import {
  context,
  live,
  toolsCases,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createToolsPosix } from "../index.ts";
import { err, fixture, freshDir, ok, removeScratch } from "./fixture.ts";

afterAll(removeScratch);

conformance(
  "tools-posix",
  () =>
    Promise.resolve({
      port: createToolsPosix({ workdir: freshDir() }),
    }),
  toolsCases,
  {
    known: {
      call: { id: "c1", name: "list_directory", arguments: {} },
      grants: [],
    },
  },
);

test("tools-posix lists `read_file`, `write_file`, `edit_file`, `list_directory`, `shell` and `git`, each with an object input schema [adapter.tools.posix]", async () => {
  const { tools } = fixture();
  const result = await tools.list({}, context(), live());
  if (!result.ok) throw new Error("list failed");
  expect(result.output.tools.map((t) => t.name)).toEqual([
    "read_file",
    "write_file",
    "edit_file",
    "list_directory",
    "shell",
    "git",
  ]);
  for (const tool of result.output.tools)
    expect(tool.inputSchema["type"]).toBe("object");
});

test("write, read with line numbers and a window, list [adapter.tools.list]", async () => {
  const f = fixture();
  expect(
    await f.call("write_file", {
      path: "a/b.txt",
      content: "one\ntwo\nthree",
    }),
  ).toEqual(ok("wrote 13 bytes to a/b.txt"));
  expect(await f.call("read_file", { path: "a/b.txt" })).toEqual(
    ok("     1\tone\n     2\ttwo\n     3\tthree"),
  );
  expect(
    await f.call("read_file", { path: "a/b.txt", offset: 1, limit: 1 }),
  ).toEqual(ok("     2\ttwo"));
  writeFileSync(join(f.dir, "z.txt"), "");
  expect(await f.call("list_directory")).toEqual(ok("a/\nz.txt"));
  expect(await f.call("list_directory", { path: "a" })).toEqual(ok("b.txt"));
});

test("edit replaces an exact, unique string and leaves $-patterns alone", async () => {
  const f = fixture();
  writeFileSync(join(f.dir, "x.ts"), "let a = 1;\nlet b = 1;\n");
  expect(
    await f.call("edit_file", {
      path: "x.ts",
      old_string: "a = 1",
      new_string: "a = '$&'",
    }),
  ).toEqual(ok("replaced 1 occurrence(s) in x.ts"));
  expect(await Bun.file(join(f.dir, "x.ts")).text()).toBe(
    "let a = '$&';\nlet b = 1;\n",
  );
});

test("edit refuses a missing, repeated or empty old_string", async () => {
  const f = fixture();
  writeFileSync(join(f.dir, "x.txt"), "aa aa");
  expect(
    await f.call("edit_file", {
      path: "x.txt",
      old_string: "b",
      new_string: "c",
    }),
  ).toEqual(err("old_string not found in x.txt"));
  expect(
    await f.call("edit_file", {
      path: "x.txt",
      old_string: "aa",
      new_string: "c",
    }),
  ).toEqual(
    err(
      "old_string is not unique (2 occurrences) in x.txt; set replace_all to replace every one",
    ),
  );
  expect(
    await f.call("edit_file", {
      path: "x.txt",
      old_string: "aa",
      new_string: "c",
      replace_all: true,
    }),
  ).toEqual(ok("replaced 2 occurrence(s) in x.txt"));
  expect(
    await f.call("edit_file", {
      path: "x.txt",
      old_string: "",
      new_string: "c",
    }),
  ).toEqual(err("old_string must not be empty"));
});

test("tools-posix answers a missing file, a binary file and arguments that do not fit the tool as `isError` results, a bad argument named by its field [adapter.tools.bad-argument]", async () => {
  const f = fixture();
  expect(await f.call("read_file", { path: "nope.txt" })).toEqual(
    err("file not found: nope.txt"),
  );
  writeFileSync(join(f.dir, "bin"), new Uint8Array([1, 0, 2]));
  expect(await f.call("read_file", { path: "bin" })).toEqual(
    err("refusing binary file: bin"),
  );
  expect(await f.call("read_file", { path: 3 })).toEqual(
    err(
      "arguments for read_file: path must be a path relative to the working directory (was a number)",
    ),
  );
  expect(await f.call("read_file", { path: "bin", offset: -1 })).toEqual(
    err(
      "arguments for read_file: offset must be a first line, counted from 0 (was -1)",
    ),
  );
});

// The containment rules themselves are the adapter kit's resolveInside;
// here, each tool that takes a path is held to them.
test("every tools-posix tool that takes a path refuses one outside the workdir, symlinks resolved [adapter.tools.path.inside]", async () => {
  const f = fixture();
  const outside = freshDir();
  symlinkSync(outside, join(f.dir, "link"));
  expect(await f.call("read_file", { path: "../x" })).toEqual(
    err("path is outside the working directory: ../x"),
  );
  expect(
    await f.call("write_file", { path: "link/new", content: "x" }),
  ).toEqual(err("path is outside the working directory: link/new"));
  expect(
    await f.call("edit_file", {
      path: "link/new",
      old_string: "a",
      new_string: "b",
    }),
  ).toEqual(err("path is outside the working directory: link/new"));
  expect(existsSync(join(outside, "new"))).toBe(false);
  expect(await f.call("list_directory", { path: ".." })).toEqual(
    err("path is outside the working directory: .."),
  );
  expect(await f.call("git", { command: "add", paths: ["../x"] })).toEqual(
    err("path is outside the working directory: ../x"),
  );
});

test("tools-posix refuses a file write inside `.git` [adapter.tools.posix.git-dir]", async () => {
  const f = fixture();
  expect(
    await f.call("write_file", { path: ".git/config", content: "x" }),
  ).toEqual(err("refusing to write inside .git: .git/config"));
});

test("an unknown tool is an error result coded not-found", async () => {
  const message = "unknown tool: rm_rf";
  expect(await fixture().call("rm_rf")).toEqual({
    ...err(message),
    error: { code: "not-found", message },
  });
});

test("tools-posix calls its `authorize(call, grants)` with each call and its grants, and a call it refuses answers an `isError` result coded `denied`, the tool not run [adapter.tools.posix.authorize]", async () => {
  const seen: { name: string; grants: readonly GrantRef[] }[] = [];
  const { tools, dir } = fixture({
    authorize: (call, grants) => {
      seen.push({ name: call.name, grants });
      return call.name !== "write_file";
    },
  });
  const grants = [{ grantId: "g1" }];
  const write: ToolCall = {
    id: "c1",
    name: "write_file",
    arguments: { path: "x", content: "" },
  };
  expect(await tools.run({ call: write, grants }, context(), live())).toEqual({
    ok: true,
    output: {
      result: {
        ...err("not authorized: write_file"),
        error: { code: "denied", message: "not authorized: write_file" },
      },
    },
  });
  expect(existsSync(join(dir, "x"))).toBe(false);
  const list: ToolCall = { id: "c1", name: "list_directory", arguments: {} };
  expect(await tools.run({ call: list, grants }, context(), live())).toEqual({
    ok: true,
    output: { result: ok(". is empty") },
  });
  expect(seen).toEqual([
    { name: "write_file", grants },
    { name: "list_directory", grants },
  ]);
});
