import { expect, test } from "bun:test";
import type { Tool } from "@corbits-experimental/core-adapter-kit";
import type { SidecarId } from "@corbits-experimental/core-protocol";
import {
  context,
  isolationCases,
  isolationReaderTool,
  live,
  specCrypto,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createIsolationInprocess } from "./index.ts";

const tool = (name: string, handler: Tool["handler"]): Tool => ({
  name,
  description: name,
  inputSchema: { type: "object" },
  handler,
});
const tools = [isolationReaderTool];

// The reader is the one `Tool` the subprocess and docker suites give
// `runSidecar`.
conformance(
  "isolation-inprocess, running the handler a sidecar of the process adapters runs [adapter.isolation.inprocess.same-handlers]",
  () =>
    Promise.resolve({
      port: createIsolationInprocess({ crypto: specCrypto(), tools }),
    }),
  isolationCases,
  { spec: {}, reader: isolationReaderTool.name },
);

// Calls the conformance reader in a sidecar: what it holds under `name`.
async function held(
  isolation: ReturnType<typeof createIsolationInprocess>,
  sidecarId: SidecarId,
  name: string,
): Promise<unknown> {
  const call = { id: "r", name: isolationReaderTool.name, arguments: { name } };
  const read = await isolation.call(
    { sidecarId, call, grants: [] },
    context(),
    live(),
  );
  return read.ok ? read.output.result.content : read.error.code;
}

test("isolation-inprocess opens a delivered envelope in this process and holds the material under its delivery name, in no result, until stop [adapter.isolation.inprocess.held][adapter.isolation.material.by-name-only]", async () => {
  const crypto = specCrypto();
  const isolation = createIsolationInprocess({ crypto, tools });
  const started = await isolation.start({ spec: {} }, context(), live());
  if (!started.ok) throw new Error(started.error.message);
  const { sidecarId, publicKey } = started.output;
  const plaintext = new TextEncoder().encode("token");
  const envelope = await crypto.seal(
    { recipientPublicKey: publicKey, plaintext, aad: publicKey },
    live(),
  );

  const first = await isolation.deliver(
    { sidecarId, envelope, name: "key" },
    context(),
    live(),
  );
  const again = await isolation.deliver(
    { sidecarId, envelope, name: "key" },
    context(),
    live(),
  );
  expect(again).toEqual(first);
  expect(JSON.stringify(first)).not.toContain("token");
  expect(await held(isolation, sidecarId, "key")).toBe("token");

  await isolation.stop({ sidecarId }, context(), live());
  expect(await held(isolation, sidecarId, "key")).toBe("not-found");
});

test("a tool given to isolation-inprocess runs on call with the call's grants and context and reads material by name, with `credential(name)` [sidecar.material.by-name][adapter.tools.handler][adapter.isolation.inprocess.call]", async () => {
  const crypto = specCrypto();
  const isolation = createIsolationInprocess({
    crypto,
    tools: [
      tool("whoami", (_args, use) => ({
        content: use.credential("key") ?? "none",
        detail: { context: use.context, grants: use.grants },
      })),
    ],
  });
  const started = await isolation.start({ spec: {} }, context(), live());
  if (!started.ok) throw new Error(started.error.message);
  const { sidecarId, publicKey } = started.output;
  const call = { id: "c1", name: "whoami", arguments: {} };
  const grants = [{ grantId: "g1" }];
  const before = await isolation.call(
    { sidecarId, call, grants },
    context(),
    live(),
  );
  expect(before.ok && before.output.result.content).toBe("none");

  const plaintext = new TextEncoder().encode("token");
  const envelope = await crypto.seal(
    { recipientPublicKey: publicKey, plaintext, aad: publicKey },
    live(),
  );
  await isolation.deliver(
    { sidecarId, envelope, name: "key" },
    context(),
    live(),
  );
  const served = context();
  expect(
    await isolation.call({ sidecarId, call, grants }, served, live()),
  ).toEqual({
    ok: true,
    output: {
      result: {
        callId: "c1",
        content: "token",
        detail: { context: served, grants },
      },
    },
  });
});

test("the tools of createIsolationInprocess may be a function of the start's PortContext: each sidecar holds the tools given for the context it was started in [adapter.isolation.inprocess.tools-by-context]", async () => {
  const isolation = createIsolationInprocess({
    crypto: specCrypto(),
    tools: ({ directorRef }) => [tool("whose", () => directorRef)],
  });
  const answer = async (directorRef: string): Promise<unknown> => {
    const served = { ...context(), directorRef };
    const started = await isolation.start({ spec: {} }, served, live());
    if (!started.ok) throw new Error(started.error.message);
    const call = { id: "c", name: "whose", arguments: {} };
    const { sidecarId } = started.output;
    const result = await isolation.call(
      { sidecarId, call, grants: [] },
      served,
      live(),
    );
    return result.ok && result.output.result.content;
  };
  expect([await answer("first"), await answer("second")]).toEqual([
    "first",
    "second",
  ]);
});
