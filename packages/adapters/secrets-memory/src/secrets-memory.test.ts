import { expect, test } from "bun:test";
import {
  context,
  live,
  secretsCases,
  specCrypto,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createSecretsMemory, type SecretEntry } from "./index.ts";

const MATERIAL = "hunter2-material";
const entry: SecretEntry = {
  credentialId: "github",
  version: "3",
  material: new TextEncoder().encode(MATERIAL),
  allow: ["agent-a"],
};
const handle = "gh";
const secrets = createSecretsMemory({
  // A secrets adapter only seals.
  crypto: specCrypto(["seal"]),
  entries: { gh: entry },
});

conformance(
  "secrets-memory",
  () => Promise.resolve({ port: secrets }),
  secretsCases,
  { agent: "agent-a", handle },
);

test('secrets-memory takes its entries at construction, each with the agents it allows (`"*"`: any): resolve names the entry\'s credential and version to an agent it allows and is `denied` to another [adapter.secrets.memory.entries]', async () => {
  const resolved = { credentialId: "github", version: "3" };
  expect(
    await secrets.resolve({ handle, agent: "agent-a" }, context(), live()),
  ).toEqual({ ok: true, output: resolved });
  const other = { handle, agent: "agent-b" };
  const refused = await secrets.resolve(other, context(), live());
  expect(refused.ok || refused.error.code).toBe("denied");
  const open = createSecretsMemory({
    crypto: specCrypto(["seal"]),
    entries: { gh: { ...entry, allow: ["*"] } },
  });
  expect(await open.resolve(other, context(), live())).toEqual({
    ok: true,
    output: resolved,
  });
});

test("secrets-memory seals through the crypto port it is given [adapter.secrets.seal.crypto]", async () => {
  const crypto = specCrypto(["seal"]);
  const sealed: unknown[] = [];
  const seal: typeof crypto.seal = async (req, ...rest) => {
    const envelope = await crypto.seal(req, ...rest);
    sealed.push(envelope);
    return envelope;
  };
  const port = createSecretsMemory({
    crypto: { ...crypto, seal },
    entries: { gh: entry },
  });
  const { publicKey } = await specCrypto().generateSealingKeyPair();
  const request = { credentialId: "github", version: "3", agent: "agent-a" };
  const result = await port.seal(
    { ...request, recipientPublicKey: publicKey },
    context(),
    live(),
  );
  expect(result.ok).toBe(true);
  expect(sealed).toHaveLength(1);
  expect(JSON.stringify(result)).toContain(JSON.stringify(sealed[0]));
});
