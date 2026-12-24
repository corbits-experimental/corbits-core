import { expect, test } from "bun:test";
import {
  context,
  live,
  toolsCases,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { type } from "arktype";
import type { Director } from "@corbits-experimental/core-protocol";
import {
  createToolsFromHandlers,
  defineTool,
  directorTools,
  type Tool,
} from "../index.ts";

const tool = (name: string, handler: Tool["handler"]): Tool =>
  defineTool({ name, handler });

const tools = createToolsFromHandlers({
  tools: [
    defineTool({
      name: "echo",
      description: "Echoes its text.",
      input: type({ text: "string" }),
      handler: ({ text }) => text,
    }),
    tool("hidden", () => ({ content: { n: 1 }, detail: "application" })),
    tool("stock", () => ({ sku: "a1", units: 2 })),
    tool("ask", (args) => ({ pending: { request: args } })),
    tool("nothing", () => undefined as unknown as string),
    tool("flagged", () => ({ isError: true })),
    tool("blocks", () => [{ type: "text", text: "hi" }]),
    tool("failed", () => ({
      content: "none left",
      isError: true,
      error: { code: "sold-out", message: "none left" },
    })),
    tool("gone", () => ({
      content: "sold out",
      isError: true,
      error: { code: "sold-out", message: "sold out", retryable: false },
    })),
    tool("busy", () => ({
      content: "come back",
      isError: true,
      error: { code: "busy", message: "come back", retryAfterMs: 30_000 },
    })),
    tool("throws", () => {
      throw new Error("disk full");
    }),
    tool("use", (_args, { call, grants, credential, context: served }) => ({
      id: call.id,
      grants,
      key: credential("key") ?? null,
      served,
    })),
    defineTool({
      name: "count",
      inputSchema: { type: "object", required: ["n"] },
      handler: () => "counted",
    }),
    tool(
      "wait",
      (_args, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            reject(new Error("stopped"));
          });
        }),
    ),
  ],
});

conformance(
  "createToolsFromHandlers",
  () => Promise.resolve({ port: tools }),
  toolsCases,
  {
    known: {
      call: { id: "c1", name: "echo", arguments: { text: "hi" } },
      grants: [],
    },
    failing: { call: { id: "c2", name: "failed", arguments: {} }, grants: [] },
    notAgain: { call: { id: "c6", name: "gone", arguments: {} }, grants: [] },
    sayingWhen: { call: { id: "c7", name: "busy", arguments: {} }, grants: [] },
    pending: {
      input: {
        call: { id: "c3", name: "ask", arguments: { amount: 3 } },
        grants: [],
      },
      pending: { request: { amount: 3 } },
    },
    badArgument: {
      input: {
        call: { id: "c4", name: "echo", arguments: { text: 1 } },
        grants: [],
      },
      content: "arguments for echo: text must be a string (was a number)",
    },
    hanging: { call: { id: "c5", name: "wait", arguments: {} }, grants: [] },
  },
);

const run = (name: string, args: Record<string, unknown>, signal = live()) =>
  tools.run(
    { call: { id: "c", name, arguments: args }, grants: [] },
    context(),
    signal,
  );

const resultOf = async (name: string, args: Record<string, unknown> = {}) => {
  const answered = await run(name, args);
  return answered.ok ? answered.output.result : answered;
};

test("a handler's answer of a string, blocks or a structured object is the result's content, and its answer of `{ content, isError?, error?, detail? }` is the result itself, each given the call's id [adapter.tools.answer][adapter.tools.answer.result-keys]", async () => {
  expect(await resultOf("blocks")).toEqual({
    callId: "c",
    content: [{ type: "text", text: "hi" }],
  });
  expect(await resultOf("failed")).toEqual({
    callId: "c",
    content: "none left",
    isError: true,
    error: { code: "sold-out", message: "none left" },
  });
  expect(await resultOf("echo", { text: "hi" })).toEqual({
    callId: "c",
    content: "hi",
  });
  expect(await resultOf("stock")).toEqual({
    callId: "c",
    content: { sku: "a1", units: 2 },
  });
  expect(await resultOf("hidden")).toEqual({
    callId: "c",
    content: { n: 1 },
    detail: "application",
  });
});

test("a pending answer needs no content [adapter.tools.answer.pending]", async () => {
  expect(await resultOf("ask", { amount: 3 })).toEqual({
    callId: "c",
    content: "",
    pending: { request: { amount: 3 } },
  });
});

test("a handler answer that is neither content nor a result (`undefined`, a result's keys without `content`) is an `isError` result naming the tool's handler [adapter.tools.answer.none]", async () => {
  expect(await resultOf("nothing")).toEqual({
    callId: "c",
    content:
      "tool nothing's handler answered undefined; answer a string, an object or { content }",
    isError: true,
  });
  expect(await resultOf("flagged")).toEqual({
    callId: "c",
    content: "tool flagged's handler answered a result without content",
    isError: true,
  });
});

test("a handler that throws answers an `isError` result whose content is the thrown message [adapter.tools.answer.throw]", async () => {
  expect(await resultOf("throws")).toEqual({
    callId: "c",
    content: "disk full",
    isError: true,
  });
});

test("a handler is called with the call's arguments and a `use` of the `call`, its `grants`, the call's `PortContext` as `context`, and a `credential(name)` that reads nothing on a tools port [adapter.tools.handler][adapter.tools.handler.context]", async () => {
  const served = { ...context(), principal: "user:ana" };
  const grants = [{ grantId: "g1" }];
  const call = { id: "c9", name: "use", arguments: {} };
  const answered = await tools.run({ call, grants }, served, live());
  expect(answered.ok && answered.output.result.content).toEqual({
    id: "c9",
    grants,
    key: null,
    served,
  });
});

test('a tool is listed as its `ToolDefinition`, `name`, `description` and `inputSchema`, without its `handler`: defined with `input`, its `inputSchema` is that type\'s JSON Schema; defined without, the `inputSchema` given as it stands, or `{ type: "object" }`; `description` is empty unless given [adapter.tools.tool][adapter.tools.input.typed][adapter.tools.input.none][adapter.tools.description]', async () => {
  const listed = await tools.list({}, context(), live());
  const offered = listed.ok ? listed.output.tools : [];
  const named = (name: string) => offered.find((t) => t.name === name);
  expect(named("echo")).toEqual({
    name: "echo",
    description: "Echoes its text.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
  });
  expect(named("count")).toEqual({
    name: "count",
    description: "",
    inputSchema: { type: "object", required: ["n"] },
  });
  expect(named("stock")?.inputSchema).toEqual({ type: "object" });
  expect(await resultOf("count")).toEqual({ callId: "c", content: "counted" });
});

test("tools that are read are read again for a name the last read lacks, and a read that throws is a Failure", async () => {
  let reads = 0;
  const read = (): Promise<Tool[]> => {
    reads += 1;
    return reads > 2
      ? Promise.reject(new Error("server down"))
      : Promise.resolve([tool("late", () => "found")]);
  };
  const looked = createToolsFromHandlers({ tools: read });
  const call = (name: string) =>
    looked.run(
      { call: { id: "c", name, arguments: {} }, grants: [] },
      context(),
      live(),
    );
  expect(await call("late")).toEqual({
    ok: true,
    output: { result: { callId: "c", content: "found" } },
  });
  expect(await call("late")).toEqual({
    ok: true,
    output: { result: { callId: "c", content: "found" } },
  });
  expect(reads).toBe(1);
  const missing = await call("nope");
  expect(missing.ok && missing.output.result.error?.code).toBe("not-found");
  expect(await looked.list({}, context(), live())).toEqual({
    ok: false,
    error: { message: "server down", code: "provider-error", retryable: true },
  });
});

const director = (hash: string, carried: Tool[]): Director => ({
  ref: "d",
  hash,
  tools: carried,
  decide: () => [],
});

test("versions of one ref held side by side serve every tool any of them carries", () => {
  const current = director("h2", [tool("lookup", () => "new")]);
  const old = director("h1", [
    tool("lookup", () => "old"),
    tool("legacy", () => "kept"),
  ]);
  const served = directorTools([current, old]).of("d");
  expect(served.map(({ name }) => name)).toEqual(["lookup", "legacy"]);
  expect(served[0]?.handler({}, { signal: live() } as never)).toBe("new");
});
