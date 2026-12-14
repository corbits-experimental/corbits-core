import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHubApp } from "./index.ts";

const tokens = (value: unknown): string => JSON.stringify(value);

const OP = tokens({ operator: [{ id: "op", token: "op" }] });

const START = {
  directorRef: "greeter",
  trigger: { type: "manual", payload: "hi" },
};

test("serves the hub on memory adapters behind a socket", async () => {
  await using app = await createHubApp({
    LOG_STORE: "memory",
    HUB_TOKENS: tokens({
      operator: [
        { id: "op-1", token: "op-1" },
        { id: "op-2", token: "op-2" },
      ],
      executor: [{ id: "ex-1", token: "ex-1", serves: ["*"] }],
    }),
  });
  const server = Bun.serve({ port: 0, fetch: (req) => app.fetch(req) });
  const url = `${server.url.origin}/runs`;
  try {
    const started = await fetch(url, {
      method: "POST",
      headers: { authorization: "Bearer op-2" },
      body: JSON.stringify(START),
    });
    expect(started.status).toBe(201);
    const listed = await fetch(url, {
      headers: { authorization: "Bearer op-1" },
    });
    const { runs } = (await listed.json()) as { runs: { status: string }[] };
    expect(runs.map((run) => run.status)).toEqual(["running"]);
    const executor = await fetch(url, {
      headers: { authorization: "Bearer ex-1" },
    });
    expect(executor.status).toBe(403);
  } finally {
    await server.stop(true);
  }
});

test("mixes a sqlite log store with a memory lease and inbox", async () => {
  const dir = mkdtempSync(join(tmpdir(), "intx-hub-"));
  try {
    await using app = await createHubApp({
      LOG_STORE: "sqlite",
      LEASE: "memory",
      INBOX: "memory",
      // A directory that does not exist yet.
      SQLITE_PATH: join(dir, "nested", "hub.db"),
      HUB_TOKENS: OP,
    });
    const started = await app.fetch(
      new Request("http://hub.test/runs", {
        method: "POST",
        headers: { authorization: "Bearer op" },
        body: JSON.stringify(START),
      }),
    );
    expect(started.status).toBe(201);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refuses to start without an operator or with an unknown store", async () => {
  await expect(createHubApp({ LOG_STORE: "memory" })).rejects.toThrow(
    "HUB_TOKENS",
  );
  await expect(
    createHubApp({ HUB_TOKENS: tokens({ operator: [] }) }),
  ).rejects.toThrow("at least one operator");
  await expect(
    createHubApp({ LOG_STORE: "redis", HUB_TOKENS: OP }),
  ).rejects.toThrow("LOG_STORE");
  await expect(
    createHubApp({ LEASE: "redis", HUB_TOKENS: OP }),
  ).rejects.toThrow("LEASE");
});

test("takes credentials by digest and refuses ones it could not take", async () => {
  const digest = new Bun.CryptoHasher("sha256").update("tok-a").digest("hex");
  await using app = await createHubApp({
    HUB_TOKENS: tokens({
      operator: [{ id: "alice", sha256: `sha256-${digest}` }],
    }),
  });
  const as = (token: string): Promise<Response> =>
    app.fetch(
      new Request("http://hub.test/runs", {
        headers: { authorization: `Bearer ${token}` },
      }),
    );
  expect((await as("tok-a")).status).toBe(200);
  expect((await as(`sha256-${digest}`)).status).toBe(401);
  await expect(createHubApp({ HUB_TOKENS: "alice:tok-a" })).rejects.toThrow(
    "HUB_TOKENS must be JSON",
  );
  await expect(
    createHubApp({
      HUB_TOKENS: tokens({
        operator: [{ id: "op", token: "op" }],
        executor: [{ id: "ex", token: "ex" }],
      }),
    }),
  ).rejects.toThrow("needs serves");
});
