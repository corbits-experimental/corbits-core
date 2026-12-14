import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { Fetch } from "@corbits-experimental/core-adapter-kit";
import {
  withBytes,
  type PortResult,
  type ToolResult,
  type Tools,
} from "@corbits-experimental/core-protocol";
import {
  context,
  live,
  toolsCases,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createToolsMcp, type ToolsMcpOptions } from "./index.ts";
import { answer } from "./__tests__/fake-mcp.ts";

const STDIO = {
  command: process.execPath,
  args: [join(import.meta.dir, "__tests__", "fake-mcp-server.ts")],
};
const TOKEN = "Bearer mcp-secret";

interface Seen {
  method: string;
  session: string | null;
  version: string | null;
  auth: string | null;
}

// An in-process Streamable HTTP server: it hands out a session at
// initialize and answers tool calls as an event stream, the rest as JSON.
function httpServer(): { fetch: Fetch; seen: Seen[]; forget(): void } {
  const seen: Seen[] = [];
  let current = "s-1";
  const respond = (init: RequestInit): Response => {
    const headers = new Headers(init.headers);
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    const message = JSON.parse(String(init.body)) as Parameters<
      typeof answer
    >[0];
    const session = headers.get("mcp-session-id");
    seen.push({
      method: message.method ?? "",
      session,
      version: headers.get("mcp-protocol-version"),
      auth: headers.get("authorization"),
    });
    if (message.method !== "initialize" && session !== current) {
      return new Response(null, { status: 404 });
    }
    const reply = answer(message);
    if (reply === undefined) return new Response(null, { status: 202 });
    if (message.method === "tools/call") {
      const note = { jsonrpc: "2.0", method: "notifications/progress" };
      const body = `event: message\ndata: ${JSON.stringify(note)}\n\ndata: ${JSON.stringify(reply)}\n\n`;
      return new Response(body, {
        headers: { "content-type": "text/event-stream" },
      });
    }
    return Response.json(reply, { headers: { "mcp-session-id": current } });
  };
  const fetch: Fetch = (_url, init = {}) => Promise.resolve(respond(init));
  return { fetch, seen, forget: () => (current = `s-${String(seen.length)}`) };
}

const opened: AsyncDisposable[] = [];
afterEach(async () => {
  await Promise.all(
    opened.splice(0).map((port) => port[Symbol.asyncDispose]()),
  );
});
function make(options: ToolsMcpOptions): Tools & AsyncDisposable {
  const port = createToolsMcp(options);
  opened.push(port);
  return port;
}

async function run(tools: Tools, name: string, args = {}): Promise<ToolResult> {
  const call = { id: "c1", name, arguments: args };
  const result = await tools.run({ call, grants: [] }, context(), live());
  if (!result.ok)
    throw new Error(`unexpected Failure: ${result.error.message}`);
  return result.output.result;
}
const names = async (tools: Tools): Promise<string[]> => {
  const listed = await tools.list({}, context(), live());
  if (!listed.ok) throw new Error(listed.error.message);
  return listed.output.tools.map((tool) => tool.name);
};
const known = (name: string) => ({
  call: { id: "c1", name, arguments: { text: "hi" } },
  grants: [],
});

conformance(
  "tools-mcp over HTTP",
  () => {
    const port = createToolsMcp({
      servers: { fake: { url: "https://mcp.example.test/mcp" } },
      fetch: httpServer().fetch,
    });
    return Promise.resolve({
      port,
      dispose: async () => {
        await port[Symbol.asyncDispose]();
      },
    });
  },
  toolsCases,
  { known: known("echo") },
);

conformance(
  "tools-mcp over stdio",
  () => {
    const port = createToolsMcp({ servers: { fake: STDIO } });
    return Promise.resolve({
      port,
      dispose: async () => {
        await port[Symbol.asyncDispose]();
      },
    });
  },
  toolsCases,
  { known: known("echo") },
);

test("over HTTP: handshake, session and version headers, every list page [adapter.tools.mcp]", async () => {
  const server = httpServer();
  const tools = make({
    servers: {
      fake: {
        url: "https://mcp.example.test/mcp",
        headers: { authorization: TOKEN },
      },
    },
    fetch: server.fetch,
  });
  expect(await names(tools)).toEqual(["echo", "picture", "broken", "crash"]);
  expect(await run(tools, "echo", { text: "hi" })).toEqual({
    callId: "c1",
    content: "hi",
    detail: { echoed: "hi" },
  });
  expect(server.seen.map((s) => s.method)).toEqual([
    "initialize",
    "notifications/initialized",
    "tools/list",
    "tools/list",
    "tools/call",
  ]);
  expect(server.seen[0]).toEqual({
    method: "initialize",
    session: null,
    version: null,
    auth: TOKEN,
  });
  expect(server.seen.at(-1)).toEqual({
    method: "tools/call",
    session: "s-1",
    version: "2025-06-18",
    auth: TOKEN,
  });
});

test("disposing tools-mcp ends each HTTP session it opened, with a DELETE carrying the session's id [adapter.tools.mcp.dispose]", async () => {
  const server = httpServer();
  const ended: (string | null)[] = [];
  const fetch: Fetch = (url, init = {}) => {
    const session = new Headers(init.headers).get("mcp-session-id");
    if (init.method === "DELETE") ended.push(session);
    return server.fetch(url, init);
  };
  const servers = { fake: { url: "https://mcp.example.test/mcp" } };
  const tools = createToolsMcp({ servers, fetch });
  await names(tools);
  expect(ended).toEqual([]);
  await tools[Symbol.asyncDispose]();
  expect(ended).toEqual(["s-1"]);
});

test("a session the server forgot fails that call and the next one starts anew", async () => {
  const server = httpServer();
  const tools = make({
    servers: { fake: { url: "https://mcp.example.test/mcp" } },
    fetch: server.fetch,
  });
  expect((await run(tools, "echo", { text: "a" })).content).toBe("a");
  server.forget();
  expect((await run(tools, "echo", { text: "b" })).isError).toBe(true);
  expect((await run(tools, "echo", { text: "c" })).content).toBe("c");
});

test("tools-mcp maps MCP content to result blocks: text, media as `bytes(source, mediaType)` handed over for the run, and resources; an MCP `isError` is a coded error result [port.ops.output.bytes][adapter.tools.mcp.content]", async () => {
  const tools = make({ servers: { fake: STDIO } });
  const handed: string[] = [];
  const blob = `sha256-${"c".repeat(64)}`;
  const content = await withBytes(
    (await run(tools, "picture")).content,
    (source, mediaType) => {
      handed.push(new TextDecoder().decode(source as Uint8Array));
      return Promise.resolve({ blob, mediaType, size: 2 });
    },
  );
  expect(handed).toEqual(["hi"]);
  expect(content).toEqual([
    { type: "text", text: "a dot" },
    {
      type: "image",
      source: { kind: "blob", blob, mediaType: "image/png", size: 2 },
    },
    { type: "text", text: "A" },
    {
      type: "document",
      title: "b.pdf",
      source: {
        kind: "url",
        mediaType: "application/pdf",
        url: "https://example.test/b.pdf",
      },
    },
  ]);
  expect(await run(tools, "broken")).toEqual({
    callId: "c1",
    content: "disk on fire",
    isError: true,
    error: { code: "tool-error", message: "disk on fire" },
  });
});

test("with several servers tools-mcp names each tool `<server>__<tool>`, and the bare name is `not-found` [adapter.tools.mcp.namespaced]", async () => {
  const tools = make({
    servers: { web: { url: "https://mcp.example.test/mcp" }, local: STDIO },
    fetch: httpServer().fetch,
  });
  const listed = await names(tools);
  expect(listed).toContain("web__echo");
  expect(listed).toContain("local__picture");
  expect((await run(tools, "local__echo", { text: "x" })).content).toBe("x");
  expect((await run(tools, "echo")).error?.code).toBe("not-found");
  expect((await run(tools, "web__nope")).error?.code).toBe("not-found");
});

test("a process that exits mid-call fails the call, and the next use restarts it", async () => {
  const tools = make({ servers: { fake: STDIO } });
  const crashed = await run(tools, "crash");
  expect(crashed.isError).toBe(true);
  expect(crashed.content).toContain("exited");
  expect((await run(tools, "echo", { text: "back" })).content).toBe("back");
});

test("an unreachable server is a retryable list Failure naming no header", async () => {
  const tools = make({
    servers: {
      fake: {
        url: "https://mcp.example.test/mcp",
        headers: { authorization: TOKEN },
      },
    },
    fetch: () => Promise.reject(new TypeError(TOKEN)),
  });
  const listed: PortResult<unknown> = await tools.list({}, context(), live());
  expect(listed.ok || listed.error).toEqual({
    message: "mcp server fake unreachable",
    code: "provider-error",
    retryable: true,
  });
});

test("a call aborted in flight is the aborted Failure", async () => {
  const tools = make({ servers: { fake: STDIO } });
  await names(tools);
  const controller = new AbortController();
  const call = { id: "c1", name: "echo", arguments: { text: "x" } };
  const pending = tools.run({ call, grants: [] }, context(), controller.signal);
  controller.abort();
  expect(await pending).toEqual({
    ok: false,
    error: { message: "aborted", code: "aborted" },
  });
});
