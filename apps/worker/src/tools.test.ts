// Which tools the DIRECTORS module brings to a sidecar and to TOOLS=local.
import { expect, test } from "bun:test";
import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { agent, tool, type Tool } from "@corbits-experimental/core";
import { context, live } from "@corbits-experimental/core-protocol/conformance";
import { portsFrom } from "./internal/app.ts";
import { moduleTools, type DirectorModule } from "./internal/env.ts";

const named = (name: string): Tool => tool({ name, run: () => name });

test("a sidecar in this process has the tools of a director's earlier versions too", async () => {
  await using stack = new AsyncDisposableStack();
  const spec = { name: "clerk", instructions: "Be brief." };
  const before = agent({ ...spec, tools: [named("old"), named("same")] });
  const now = agent({ ...spec, tools: [named("same")], previous: [before] });
  const module = { directors: { clerk: now } };
  const crypto = createCryptoWebcrypto();
  const tools = moduleTools({ env: {}, module, stack, crypto });
  expect(tools.of("clerk").map(({ name }) => name)).toEqual(["same", "old"]);
});

test("TOOLS=local is a port for the module's own tools alone, and none where it exports none", async () => {
  await using stack = new AsyncDisposableStack();
  const env = { ACCESS_ALLOW_ALL: "1" };
  const localOf = (module: DirectorModule) =>
    portsFrom({ env, module, stack }).tools;
  expect(localOf({ directors: {} })).toBeUndefined();
  const local = localOf({ directors: {}, tools: [named("lookup")] });
  const listed = await local?.list({}, context(), live());
  expect(listed?.ok && listed.output.tools.map(({ name }) => name)).toEqual([
    "lookup",
  ]);
});
