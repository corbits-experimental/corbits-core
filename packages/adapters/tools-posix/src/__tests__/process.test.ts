import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { ToolCall } from "@corbits-experimental/core-protocol";
import { context, live } from "@corbits-experimental/core-protocol/conformance";
import { createToolsPosix } from "../index.ts";
import {
  err,
  fixture,
  freshDir,
  gitFree,
  ok,
  removeScratch,
} from "./fixture.ts";

afterAll(removeScratch);

test("shell returns output, and the exit code when it is not zero", async () => {
  const f = fixture();
  expect(await f.call("shell", { command: "echo hi; echo err >&2" })).toEqual(
    ok("hi\nerr\n"),
  );
  expect(await f.call("shell", { command: "pwd -P" })).toEqual(
    ok(`${realpathSync(f.dir)}\n`),
  );
  expect(await f.call("shell", { command: "echo no; exit 3" })).toEqual(
    ok("exit code 3\nno\n"),
  );
});

test("shell bounds its output", async () => {
  const f = fixture();
  const result = await f.call("shell", {
    command: "head -c 200000 /dev/zero | tr '\\0' a",
  });
  const content = result.content as string;
  expect(content.endsWith("[output truncated]")).toBe(true);
  expect(content.length).toBe(64 * 1024 + "\n[output truncated]".length);
});

test("a shell timeout kills the process tree and is an error result", async () => {
  const f = fixture({ timeoutMs: 200 });
  const started = Date.now();
  expect(await f.call("shell", { command: "sleep 5 & sleep 5" })).toEqual(
    err("command timed out after 200ms"),
  );
  expect(await f.call("shell", { command: "sleep 5", timeout_ms: 50 })).toEqual(
    err("command timed out after 50ms"),
  );
  expect(Date.now() - started).toBeLessThan(2000);
});

test("a shell abort kills the process and is an aborted Failure", async () => {
  const f = fixture();
  const controller = new AbortController();
  const call: ToolCall = {
    id: "c1",
    name: "shell",
    arguments: { command: "sleep 0.4; touch marker" },
  };
  const pending = f.tools.run(
    { call, grants: [] },
    context(),
    controller.signal,
  );
  setTimeout(() => {
    controller.abort();
  }, 50);
  expect(await pending).toEqual({
    ok: false,
    error: expect.objectContaining({ code: "aborted" }),
  });
  await sleep(700);
  expect(existsSync(join(f.dir, "marker"))).toBe(false);
});

test("git status, add, commit, log and diff in a repository", async () => {
  const f = fixture();
  Bun.spawnSync(["git", "init", "-q", "-b", "main"], {
    cwd: f.dir,
    env: gitFree,
  });
  writeFileSync(join(f.dir, "a.txt"), "one\n");
  expect(await f.call("git", { command: "status" })).toEqual(
    ok("## No commits yet on main\n?? a.txt\n"),
  );
  expect(await f.call("git", { command: "add", paths: ["a.txt"] })).toEqual(
    ok(""),
  );
  const commit = await f.call("git", { command: "commit", message: "first" });
  expect(commit.isError).toBeUndefined();
  expect(commit.content as string).toContain("first");
  expect((await f.call("git", { command: "log" })).content as string).toMatch(
    /^[0-9a-f]+ first\n$/u,
  );
  writeFileSync(join(f.dir, "a.txt"), "two\n");
  expect(
    (await f.call("git", { command: "diff" })).content as string,
  ).toContain("+two");
  expect(await f.call("git", { command: "diff", staged: true })).toEqual(
    ok(""),
  );
});

test("git refuses commands outside the subset and incomplete ones", async () => {
  const f = fixture();
  expect(await f.call("git", { command: "push" })).toEqual(
    err(
      'arguments for git: command must be "add", "commit", "diff", "log" or "status" (was "push")',
    ),
  );
  expect(await f.call("git", { command: "add" })).toEqual(
    err("git add needs at least one path"),
  );
  expect(await f.call("git", { command: "commit", message: " " })).toEqual(
    err("git commit needs a non-empty message"),
  );
});

test("git never acts on a repository enclosing the workdir", async () => {
  const outer = freshDir();
  Bun.spawnSync(["git", "init", "-q"], { cwd: outer, env: gitFree });
  mkdirSync(join(outer, "inner"));
  const tools = createToolsPosix({
    workdir: join(outer, "inner"),
    env: gitFree,
  });
  const call: ToolCall = {
    id: "c1",
    name: "git",
    arguments: { command: "status" },
  };
  const result = await tools.run({ call, grants: [] }, context(), live());
  expect(result.ok && result.output.result.content).toContain(
    "not a git repository",
  );
});
