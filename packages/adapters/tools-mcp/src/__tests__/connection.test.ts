import { expect, test } from "bun:test";
import type { Fetch } from "@corbits-experimental/core-adapter-kit";
import { httpTransport } from "../internal/http.ts";
import { client, type Client } from "../internal/rpc.ts";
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
const list = (mcp: Client): Promise<unknown> =>
  mcp.request("tools/list", {}, never());
const echo = (mcp: Client, text: string): Promise<unknown> =>
  mcp.request("tools/call", { name: "echo", arguments: { text } }, never());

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
