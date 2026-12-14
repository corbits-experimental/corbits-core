import { expect, test } from "bun:test";
import {
  context,
  live,
  specCrypto,
} from "@corbits-experimental/core-protocol/conformance";
import { createSecretsFromStore, type StoreHandle } from "../index.ts";

const VALUE = "hunter2-kit-material";

const code = (result: { ok: boolean; error?: { code?: string } }) =>
  result.ok || result.error?.code;

// A store at version 4 that counts its reads.
function store() {
  const reads: StoreHandle[] = [];
  const secrets = createSecretsFromStore({
    crypto: specCrypto(["seal"]),
    handles: { gh: { allow: ["agent-a"], credentialId: "github" } },
    read: (handle) => {
      reads.push(handle);
      return Promise.resolve({
        ok: true,
        output: { value: VALUE, version: "4" },
      });
    },
  });
  const seal = async (
    credentialId: string,
    version: string,
    agent = "agent-a",
  ) => {
    const key = (await specCrypto().generateSealingKeyPair()).publicKey;
    return secrets.seal(
      { credentialId, version, recipientPublicKey: key, agent },
      context(),
      live(),
    );
  };
  return { secrets, reads, seal };
}

test("an unknown handle is not-found and a refused agent denied, before any read", async () => {
  const { secrets, reads, seal } = store();
  const resolve = (handle: string, agent: string) =>
    secrets.resolve({ handle, agent }, context(), live());
  expect(code(await resolve("gh", "agent-b"))).toBe("denied");
  expect(code(await resolve("nope", "agent-a"))).toBe("not-found");
  expect(code(await seal("github", "4", "agent-b"))).toBe("denied");
  expect(code(await seal("gitlab", "4"))).toBe("not-found");
  expect(reads).toEqual([]);
});
