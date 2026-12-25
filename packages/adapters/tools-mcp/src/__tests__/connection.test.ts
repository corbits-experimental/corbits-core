import { expect, test } from "bun:test";
import type { Fetch } from "@corbits-experimental/core-adapter-kit";
import { httpTransport } from "../internal/http.ts";
import { client, type Client } from "../internal/client.ts";
import type { RpcMessage, Transport } from "../internal/rpc.ts";
import { answer } from "./fake-mcp.ts";

// A Streamable HTTP server whose every initialize opens a session of its
// own; `reached` runs before each POST is answered.
function server(
  reached: (method: string, init: RequestInit) => Promise<void> | undefined,
) {
  const live = new Set<string>();
  const ended: string[] = [];
  let sessions = 0;
  const fetch: Fetch = async (_url, init = {}) => {
    const session = new Headers(init.headers).get("mcp-session-id") ?? "";
    if (init.method === "DELETE") {
      live.delete(session);
      ended.push(session);
      return new Response(null, { status: 204 });
    }
    const message = JSON.parse(String(init.body)) as Parameters<
      typeof answer
    >[0];
    await reached(message.method ?? "", init);
    if (message.method === "initialize") {
      sessions += 1;
      const id = `s-${String(sessions)}`;
      live.add(id);
      return Response.json(answer(message), {
        headers: { "mcp-session-id": id },
      });
    }
    if (!live.has(session)) return new Response(null, { status: 404 });
    return Response.json(answer(message) ?? null);
  };
  const url = "https://mcp.example.test/mcp";
  const mcp = client("fake", () => httpTransport("fake", { url }, fetch));
  return { mcp, live, ended };
}

const never = (): AbortSignal => new AbortController().signal;
const list = (mcp: Client, signal = never()): Promise<unknown> =>
  mcp.request("tools/list", {}, signal);
const echo = (mcp: Client, text: string): Promise<unknown> =>
  mcp.request("tools/call", { name: "echo", arguments: { text } }, never());

// Rejects as a fetch does, once its signal aborts.
const aborted = ({ signal }: Pick<RequestInit, "signal">): Promise<never> =>
  new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => {
      reject(signal.reason as Error);
    });
  });

const TOOLS = { tools: expect.any(Array) };

test("a call aborted while it connects ends alone: another waiting for the same connection is answered", async () => {
  const open = Promise.withResolvers<void>();
  const { mcp } = server((_method, init) =>
    Promise.race([open.promise, aborted(init)]),
  );
  const leaving = new AbortController();
  const first = list(mcp, leaving.signal);
  const second = list(mcp);
  leaving.abort();
  await expect(first).rejects.toThrow("aborted");
  open.resolve();
  expect(await second).toMatchObject(TOOLS);
});

test("connecting ends once every call that waits for it is aborted, and the next call connects anew", async () => {
  let hung = 0;
  let hangs = true;
  const { mcp } = server((_method, init) => {
    if (!hangs) return Promise.resolve();
    hung += 1;
    return aborted(init).finally(() => (hung -= 1));
  });
  const leaving = new AbortController();
  const both = [list(mcp, leaving.signal), list(mcp, leaving.signal)];
  expect(hung).toBe(1);
  leaving.abort();
  const settled = await Promise.allSettled(both);
  expect(settled.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
  expect(hung).toBe(0);
  hangs = false;
  expect(await list(mcp)).toMatchObject(TOOLS);
});

test("a call that hears late that its session is lost leaves the new session open", async () => {
  const late = Promise.withResolvers<void>();
  const { mcp, live, ended } = server((_method, init) =>
    String(init.body).includes("late") ? late.promise : undefined,
  );
  await list(mcp);
  live.clear();
  const slow = echo(mcp, "late");
  await expect(echo(mcp, "a")).rejects.toThrow("ended the session");
  await echo(mcp, "b");
  late.resolve();
  await expect(slow).rejects.toThrow("ended the session");
  expect(ended).toEqual(["s-1"]);
  expect([...live]).toEqual(["s-2"]);
});

// A client whose transport hangs in `method`, then takes a while to close.
function slowToClose(method: string) {
  const reached = Promise.withResolvers<void>();
  let closed = 0;
  const transport: Transport = {
    send(sent, signal) {
      if (sent.method !== method) {
        return Promise.resolve(answer(sent as never) as RpcMessage);
      }
      reached.resolve();
      return aborted({ signal });
    },
    async [Symbol.asyncDispose]() {
      await Bun.sleep(50);
      closed += 1;
    },
  };
  const mcp = client("fake", () => transport);
  return { mcp, reached: reached.promise, closed: () => closed };
}

test.each(["initialize", "notifications/initialized"])(
  "a call aborted in %s ends at once, and the dispose waits until its connection has closed",
  async (method) => {
    const { mcp, reached, closed } = slowToClose(method);
    const leaving = new AbortController();
    const call = list(mcp, leaving.signal);
    await reached;
    leaving.abort();
    await expect(call).rejects.toThrow("aborted");
    expect(closed()).toBe(0);
    await mcp[Symbol.asyncDispose]();
    expect(closed()).toBe(1);
  },
);
