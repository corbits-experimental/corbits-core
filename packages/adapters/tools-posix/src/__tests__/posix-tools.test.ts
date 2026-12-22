import { afterAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  createToolsFromHandlers,
  heldTools,
} from "@corbits-experimental/core-adapter-kit";
import type { ToolCall, ToolResult } from "@corbits-experimental/core-protocol";
import { context, live } from "@corbits-experimental/core-protocol/conformance";
import {
  createToolsPosix,
  posixTools,
  type ToolsPosixOptions,
} from "../index.ts";
import { freshDir, gitFree, removeScratch } from "./fixture.ts";

afterAll(removeScratch);

const toolCall = (name: string, args: Record<string, unknown>): ToolCall => ({
  id: "c1",
  name,
  arguments: args,
});

// One call answered three ways: the port, a port over the exported tools, and
// the exported tools held as a sidecar or the in-process isolation adapter
// holds them (`heldTools`, which both run).
async function everywhere(
  options: ToolsPosixOptions,
  call: ToolCall,
): Promise<[ToolResult, ToolResult, ToolResult]> {
  const viaPort = async (port: ReturnType<typeof createToolsPosix>) => {
    const result = await port.run({ call, grants: [] }, context(), live());
    if (!result.ok) throw new Error(`unexpected Failure: ${result.error.code}`);
    return result.output.result;
  };
  const held = heldTools(posixTools(options));
  return [
    await viaPort(createToolsPosix(options)),
    await viaPort(createToolsFromHandlers({ tools: posixTools(options) })),
    await held.run(call, { context: context(), grants: [], signal: live() }),
  ];
}

test("`posixTools(options)` returns the Tools `createToolsPosix(options)` is built over: the same names and schemas, and the same answers wherever they run, path checks, `.git` refusal and an `authorize` refusal coded `denied` included [adapter.tools.posix.tools]", async () => {
  const workdir = freshDir();
  mkdirSync(join(workdir, ".git"));
  const options: ToolsPosixOptions = {
    workdir,
    env: gitFree,
    authorize: (call) => call.name !== "shell",
  };

  const listed = await createToolsPosix(options).list({}, context(), live());
  if (!listed.ok) throw new Error("list failed");
  const exported = posixTools(options).map(
    ({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    }),
  );
  expect(exported).toEqual(listed.output.tools);

  const [wrote, ...writes] = await everywhere(
    options,
    toolCall("write_file", { path: "a.txt", content: "one" }),
  );
  expect(wrote).toEqual({ callId: "c1", content: "wrote 3 bytes to a.txt" });
  expect(writes).toEqual([wrote, wrote]);

  const [read, outside, inGit, refused] = await Promise.all(
    [
      toolCall("read_file", { path: "a.txt" }),
      toolCall("read_file", { path: "../outside.txt" }),
      toolCall("write_file", { path: ".git/config", content: "x" }),
      toolCall("shell", { command: "echo hi" }),
    ].map(async (each) => {
      const [answer, ...others] = await everywhere(options, each);
      expect(others).toEqual([answer, answer]);
      return answer;
    }),
  );
  expect(read).toEqual({ callId: "c1", content: "     1\tone" });
  expect(outside?.isError).toBe(true);
  expect(inGit?.isError).toBe(true);
  expect(inGit?.content).toContain("refusing to write inside .git");
  expect(refused?.error?.code).toBe("denied");
});
