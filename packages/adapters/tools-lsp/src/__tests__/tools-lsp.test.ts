import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ToolCall,
  type ToolResult,
  type Tools,
} from "@corbits-experimental/core-protocol";
import {
  context,
  live,
  toolsCases,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createToolsLsp, type ToolsLspOptions } from "../index.ts";

type ToolsLsp = ReturnType<typeof createToolsLsp>;

const scratch = mkdtempSync(join(tmpdir(), "intx-tools-lsp-"));
let made: ToolsLsp[] = [];
afterEach(async () => {
  await Promise.all(made.map((tools) => tools[Symbol.asyncDispose]()));
  made = [];
});
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

let dirs = 0;
const freshDir = (): string => {
  dirs += 1;
  const dir = join(scratch, `w${String(dirs)}`);
  mkdirSync(dir);
  return dir;
};
const server = (mode: string): { command: string[] } => ({
  command: [
    process.execPath,
    join(import.meta.dir, "fake-lsp-server.ts"),
    mode,
  ],
});
const ok = (content: string): ToolResult => ({ callId: "c1", content });
const err = (content: string): ToolResult => ({
  callId: "c1",
  content,
  isError: true,
});

const notFound = (name: string): ToolResult => {
  const message = `unknown tool: ${name}`;
  return { ...err(message), error: { code: "not-found", message } };
};

const SOURCE = "const answer = 1;\nconst ERROR = answer;\n";

function fixture(mode = "ok", options: Partial<ToolsLspOptions> = {}) {
  const dir = freshDir();
  writeFileSync(join(dir, "a.ts"), SOURCE);
  const tools = createToolsLsp({
    workdir: dir,
    servers: { typescript: server(mode) },
    timeoutMs: 1000,
    ...options,
  });
  made.push(tools);
  return {
    tools,
    dir,
    async call(
      name: string,
      args: Record<string, unknown>,
    ): Promise<ToolResult> {
      const call: ToolCall = { id: "c1", name, arguments: args };
      const result = await tools.run({ call, grants: [] }, context(), live());
      if (!result.ok)
        throw new Error(`unexpected Failure: ${result.error.code}`);
      return result.output.result;
    },
  };
}

conformance(
  "tools-lsp",
  () => {
    const dir = freshDir();
    writeFileSync(join(dir, "a.ts"), SOURCE);
    const tools = createToolsLsp({
      workdir: dir,
      servers: { typescript: server("ok") },
      timeoutMs: 1000,
    });
    return Promise.resolve({
      port: tools,
      dispose: async () => {
        await tools[Symbol.asyncDispose]();
      },
    });
  },
  toolsCases,
  {
    known: {
      call: { id: "c1", name: "diagnostics", arguments: { path: "a.ts" } },
      grants: [],
    },
    badArgument: {
      input: {
        call: {
          id: "c2",
          name: "hover",
          arguments: { path: "a.ts", line: 0, character: 1 },
        },
        grants: [],
      },
      content: "arguments for hover: line must be an integer from 1 (was 0)",
    },
  },
);

test("tools-lsp lists `diagnostics`, `hover` and `definition`, each with an object input schema, and starts a language server only when a tool is first called: one whose server cannot start still lists [adapter.tools.lsp]", async () => {
  const result = await fixture("crash").tools.list({}, context(), live());
  if (!result.ok) throw new Error("list failed");
  expect(result.output.tools.map((t) => t.name)).toEqual([
    "diagnostics",
    "hover",
    "definition",
  ]);
  for (const tool of result.output.tools)
    expect(tool.inputSchema["type"]).toBe("object");
});

test("diagnostics reports what the server publishes, on every reopening", async () => {
  const f = fixture();
  const expected = ok(
    '<diagnostics file="a.ts">\nERROR [2:7] found ERROR\n</diagnostics>',
  );
  expect(await f.call("diagnostics", { path: "a.ts" })).toEqual(expected);
  expect(await f.call("diagnostics", { path: "a.ts" })).toEqual(expected);
  writeFileSync(join(f.dir, "a.ts"), "const fine = 1;\n");
  expect(await f.call("diagnostics", { path: "a.ts" })).toEqual(
    ok("no diagnostics for a.ts"),
  );
});

test("hover and definition answer at a 1-based position", async () => {
  const f = fixture();
  expect(
    await f.call("hover", { path: "a.ts", line: 2, character: 16 }),
  ).toEqual(ok("word answer"));
  expect(
    await f.call("definition", { path: "a.ts", line: 2, character: 16 }),
  ).toEqual(ok("a.ts:1:7"));
  expect(
    await f.call("hover", { path: "a.ts", line: 0, character: 1 }),
  ).toEqual(err("arguments for hover: line must be an integer from 1 (was 0)"));
});

test("a server that publishes nothing is reported, not waited on forever", async () => {
  const f = fixture("silent", { timeoutMs: 100 });
  expect(await f.call("diagnostics", { path: "a.ts" })).toEqual(
    ok("no diagnostics published for a.ts within 100ms"),
  );
});

test("a request the server never answers times out as an error result", async () => {
  const f = fixture("stall", { timeoutMs: 100 });
  expect(
    await f.call("hover", { path: "a.ts", line: 1, character: 7 }),
  ).toEqual(err("textDocument/hover timed out after 100ms"));
});

test("an abort mid-request is an aborted Failure", async () => {
  const { tools } = fixture("stall", { timeoutMs: 5000 });
  const controller = new AbortController();
  const call: ToolCall = {
    id: "c1",
    name: "definition",
    arguments: { path: "a.ts", line: 1, character: 7 },
  };
  const pending = tools.run({ call, grants: [] }, context(), controller.signal);
  setTimeout(() => {
    controller.abort();
  }, 300);
  expect(await pending).toEqual({
    ok: false,
    error: expect.objectContaining({ code: "aborted" }),
  });
});

test("a server that fails to start, or none configured, is an error result", async () => {
  const f = fixture("crash");
  const crashed = await f.call("diagnostics", { path: "a.ts" });
  expect(crashed.isError).toBe(true);
  expect(crashed.content).toStartWith(
    "language server for typescript failed to start",
  );
  writeFileSync(join(f.dir, "b.py"), "");
  expect(await f.call("diagnostics", { path: "b.py" })).toEqual(
    err("no language server configured for python: b.py"),
  );
});

test("tools-lsp refuses a path outside the workdir, then a file that does not exist; an unknown tool is `not-found` [adapter.tools.lsp.missing-file][adapter.tools.path.inside]", async () => {
  const f = fixture();
  const outside = join(fixture().dir, "a.ts");
  expect(await f.call("diagnostics", { path: outside })).toEqual(
    err(`path is outside the working directory: ${outside}`),
  );
  expect(await f.call("diagnostics", { path: "missing.ts" })).toEqual(
    err("file not found: missing.ts"),
  );
  expect(await f.call("rename", {})).toEqual(notFound("rename"));
});

// A stand-in for a composed port such as tools-posix: one tool that writes
// the file it is given.
function writingPort(dir: string): Tools {
  return {
    list: () =>
      Promise.resolve({
        ok: true,
        output: {
          tools: [{ name: "write_file", description: "", inputSchema: {} }],
        },
      }),
    run: ({ call }) => {
      if (call.name !== "write_file") {
        return Promise.resolve({
          ok: true,
          output: { result: notFound(call.name) },
        });
      }
      writeFileSync(
        join(dir, String(call.arguments["path"])),
        String(call.arguments["content"]),
      );
      return Promise.resolve({ ok: true, output: { result: ok("wrote") } });
    },
  };
}

const write = (content: string): ToolCall => ({
  id: "c1",
  name: "write_file",
  arguments: { path: "w.ts", content },
});

function composed(diagnoseAfter?: string[]): ToolsLsp {
  const dir = freshDir();
  const tools = createToolsLsp({
    workdir: dir,
    servers: { typescript: server("ok") },
    inner: writingPort(dir),
    ...(diagnoseAfter === undefined ? {} : { diagnoseAfter }),
  });
  made.push(tools);
  return tools;
}

test("tools-lsp composed over an `inner` Tools port lists the inner tools first [adapter.tools.lsp.inner]", async () => {
  const listed = await composed().list({}, context(), live());
  expect(listed.ok && listed.output.tools.map((t) => t.name)).toEqual([
    "write_file",
    "diagnostics",
    "hover",
    "definition",
  ]);
});

test("tools-lsp composed over an `inner` Tools port appends diagnostics to the result of a tool named in `diagnoseAfter` [adapter.tools.lsp.inner]", async () => {
  const tools = composed(["write_file"]);
  const run = (call: ToolCall) =>
    tools.run({ call, grants: [] }, context(), live());
  expect(await run(write("ERROR"))).toEqual({
    ok: true,
    output: {
      result: ok(
        'wrote\n<diagnostics file="w.ts">\nERROR [1:1] found ERROR\n</diagnostics>',
      ),
    },
  });
  expect(await run(write("fine"))).toEqual({
    ok: true,
    output: { result: ok("wrote") },
  });
  expect(await run({ id: "c1", name: "nope", arguments: {} })).toEqual({
    ok: true,
    output: { result: notFound("nope") },
  });
});

test("without `diagnoseAfter`, tools-lsp follows no inner call with diagnostics [adapter.tools.lsp.inner]", async () => {
  const result = await composed().run(
    { call: write("ERROR"), grants: [] },
    context(),
    live(),
  );
  expect(result).toEqual({ ok: true, output: { result: ok("wrote") } });
});
