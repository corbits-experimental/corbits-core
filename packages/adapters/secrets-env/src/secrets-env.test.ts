import { expect, test } from "bun:test";
import {
  context,
  live,
  secretsCases,
  specCrypto,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createSecretsEnv, type SecretsEnvOptions } from "./index.ts";

const VALUE = "ghp_hunter2-env-material";
const options: SecretsEnvOptions = {
  // A secrets adapter only seals.
  crypto: specCrypto(["seal"]),
  handles: {
    gh: { env: "GH_TOKEN", allow: ["agent-a"], version: "3" },
    unset: { env: "NOT_SET", allow: ["agent-a"] },
  },
  env: { GH_TOKEN: VALUE },
};
const h = (name: string) => name;
const code = (result: { ok: boolean; error?: { code?: string } }) =>
  result.ok ? "ok" : result.error?.code;

conformance(
  "secrets-env",
  () =>
    Promise.resolve({
      port: createSecretsEnv(options),
    }),
  secretsCases,
  { agent: "agent-a", handle: h("gh") },
);

test("the handles of secrets-env name environment variables, each with its allowed agents and its version: resolve names the handle's version and is `denied` to an agent the handle does not allow; an unset variable is not-found, naming the variable [adapter.secrets.env.handles][adapter.secrets.env.unset]", async () => {
  const secrets = createSecretsEnv(options);
  const resolve = (handle: string, agent: string) =>
    secrets.resolve({ handle: h(handle), agent }, context(), live());
  expect(await resolve("gh", "agent-a")).toEqual({
    ok: true,
    output: { credentialId: "gh", version: "3" },
  });
  expect(code(await resolve("gh", "agent-b"))).toBe("denied");
  expect(await resolve("unset", "agent-a")).toEqual({
    ok: false,
    error: {
      message: "variable NOT_SET is not set",
      code: "not-found",
      retryable: false,
    },
  });
  expect(await resolve("nope", "agent-a")).toEqual({
    ok: false,
    error: {
      message: "no credential nope",
      code: "not-found",
      retryable: false,
    },
  });
  const { publicKey } = await specCrypto().generateSealingKeyPair();
  const sealed = await createSecretsEnv({ ...options, env: {} }).seal(
    {
      credentialId: "gh",
      version: "3",
      recipientPublicKey: publicKey,
      agent: "agent-a",
    },
    context(),
    live(),
  );
  expect(code(sealed)).toBe("not-found");
});
