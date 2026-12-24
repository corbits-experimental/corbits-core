import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cborCodec,
  type InboundMessage,
  type Tools,
} from "@corbits-experimental/core-protocol";
import { context, live } from "@corbits-experimental/core-protocol/conformance";
import { type Env } from "@corbits-experimental/core-adapter-kit";
import { portsFrom } from "./internal/app.ts";
import { hubOf } from "./internal/env.ts";
import { runOfMail } from "./internal/mail.ts";

const NONE = { directors: {} };
const ALLOW = { ACCESS_ALLOW_ALL: "1" };

// The ports `env` chooses, opened on `stack`.
function ports(env: Env, stack: AsyncDisposableStack) {
  return portsFrom({ env, module: NONE, stack });
}

async function accessFrom(env: Env) {
  await using stack = new AsyncDisposableStack();
  return ports(env, stack).access;
}

const read = { agent: "agent:a", action: "tool:read", resource: "run:r" };
const write = { agent: "agent:a", action: "tool:write", resource: "run:r" };

test("ACCESS=static with no rules refuses to start unless told to allow all", async () => {
  await expect(accessFrom({})).rejects.toThrow("ACCESS_ALLOW_ALL");
  await expect(accessFrom({ ACCESS_ALLOW_ALL: "yes" })).rejects.toThrow(
    "ACCESS_RULES",
  );
  const access = await accessFrom({ ACCESS_ALLOW_ALL: "1" });
  const answer = await access.decide(read, context(), live());
  expect(answer).toEqual({ ok: true, output: { decision: "allow" } });
});

test("a static policy with rules denies what no rule matches", async () => {
  const rules = JSON.stringify([
    { action: "tool:read", resource: "*", decision: "allow" },
  ]);
  const ruled = await accessFrom({ ACCESS_RULES: rules });
  expect(await ruled.decide(read, context(), live())).toEqual({
    ok: true,
    output: { decision: "allow" },
  });
  expect(await ruled.decide(write, context(), live())).toEqual({
    ok: true,
    output: { decision: "deny" },
  });
});

test("ACCESS_ALLOW_ALL=1 beside rules allows what they do not match", async () => {
  const rules = JSON.stringify([
    { action: "tool:write", resource: "*", decision: "deny" },
  ]);
  const access = await accessFrom({
    ACCESS_RULES: rules,
    ACCESS_ALLOW_ALL: "1",
  });
  expect(await access.decide(write, context(), live())).toEqual({
    ok: true,
    output: { decision: "deny" },
  });
  expect(await access.decide(read, context(), live())).toEqual({
    ok: true,
    output: { decision: "allow" },
  });
});

const HUB = { HUB_URL: "http://127.0.0.1:1", HUB_TOKEN: "ex" };
const SMTP = { SMTP_HOST: "127.0.0.1", MAIL_FROM: "agent@example.invalid" };

async function names(tools: Tools | undefined): Promise<string[]> {
  const listed = await tools?.list({}, context(), live());
  return listed?.ok ? listed.output.tools.map((tool) => tool.name) : [];
}

const to = (address: string): InboundMessage => ({ to: [address] });

test("each adapter choice constructs and disposes", async () => {
  const workdir = await mkdtemp(join(tmpdir(), "worker-env-"));
  await using stack = new AsyncDisposableStack();
  ports(
    {
      ...ALLOW,
      ...HUB,
      ...SMTP,
      MESSAGING: "mail",
      ISOLATION: "docker",
      DOCKER_CPUS: "1",
      DOCKER_MEMORY_MB: "256",
      SECRETS: "infisical",
      INFISICAL_TOKEN: "token",
      INFISICAL_PROJECT_ID: "project",
      INFISICAL_ENVIRONMENT: "dev",
      SECRETS_HANDLES: JSON.stringify({
        key: { path: "/", key: "KEY", allow: ["agent"] },
      }),
    },
    stack,
  );
  const lsp = ports(
    {
      ...ALLOW,
      TOOLS: "posix+lsp",
      TOOLS_WORKDIR: workdir,
      LSP_SERVERS: JSON.stringify({ typescript: { command: ["true"] } }),
      LSP_DIAGNOSE_AFTER: "write_file, edit_file",
    },
    stack,
  ).tools;
  const mail = ports({ ...ALLOW, TOOLS: "mail" }, stack).tools;
  expect(await names(lsp)).toContain("shell");
  expect(await names(mail)).toEqual(["send_mail"]);
});

test("TOOLS=mcp, SECRETS=vault and ACCESS=openfga construct from their variables", async () => {
  await using stack = new AsyncDisposableStack();
  ports(
    {
      ...ALLOW,
      TOOLS: "mcp",
      MCP_SERVERS: JSON.stringify({
        docs: { url: "http://127.0.0.1:1/mcp" },
        files: { command: "true", args: [] },
      }),
    },
    stack,
  );
  expect(() => ports({ ...ALLOW, TOOLS: "mcp" }, stack)).toThrow("MCP_SERVERS");
  ports(
    {
      ...ALLOW,
      SECRETS: "vault",
      VAULT_ADDR: "http://127.0.0.1:1",
      VAULT_TOKEN: "token",
      VAULT_NAMESPACE: "team",
    },
    stack,
  );
  expect(() => ports({ ...ALLOW, SECRETS: "vault" }, stack)).toThrow(
    "VAULT_ADDR",
  );
  await accessFrom({
    ACCESS: "openfga",
    OPENFGA_API_URL: "http://127.0.0.1:1",
    OPENFGA_STORE_ID: "store",
    OPENFGA_ASK_RELATION: "can_call_with_approval",
  });
  await expect(accessFrom({ ACCESS: "openfga" })).rejects.toThrow(
    "OPENFGA_API_URL",
  );
});

test("TOOLS=posix+lsp needs LSP_SERVERS", async () => {
  await using stack = new AsyncDisposableStack();
  expect(() =>
    ports({ ...ALLOW, TOOLS: "posix+lsp", TOOLS_WORKDIR: tmpdir() }, stack),
  ).toThrow("LSP_SERVERS");
});

test("a mail belongs to the run its address names after a plus", () => {
  expect(runOfMail(to("Agent <agent+run-1@example.com>"))).toBe("run-1");
  expect(runOfMail({ to: ["agent@example.com"], cc: ["x+r2@y.z"] })).toBe("r2");
  expect(runOfMail(to("agent@example.com"))).toBeUndefined();
});

test("INFERENCE names several adapters, each answering its own sourceId", async () => {
  await using stack = new AsyncDisposableStack();
  const { inference } = portsFrom({
    env: {
      ...ALLOW,
      INFERENCE: "openai, scripted",
      OPENAI_API_KEY: "key",
      OPENAI_BASE_URL: "http://127.0.0.1:1",
    },
    module: { directors: {}, script: ["from the script"] },
    stack,
  });
  const ask = (sourceId: string) =>
    inference.complete(
      { source: { sourceId }, turns: [], tools: [] },
      context(),
      live(),
    );
  const scripted = await ask("scripted");
  expect(scripted.ok && scripted.output.turn.content).toEqual([
    { type: "text", text: "from the script" },
  ]);
  // Any other source goes to the first named.
  expect((await ask("default")).ok).toBe(false);
});

test("HUB_URL off loopback over plain http is refused unless HUB_INSECURE=1, and HUB_CA, HUB_PIN and HUB_CODEC reach the transport", async () => {
  const lan = { HUB_URL: "http://hub.lan", HUB_TOKEN: "ex", MESSAGING: "http" };
  await using stack = new AsyncDisposableStack();
  expect(() => ports({ ...ALLOW, ...lan }, stack)).toThrow(
    "http://hub.lan is not loopback: use https, or pass insecure: true",
  );
  ports({ ...ALLOW, ...lan, HUB_INSECURE: "1" }, stack);
  const dir = await mkdtemp(join(tmpdir(), "worker-ca-"));
  const ca = join(dir, "ca.pem");
  const pem = "-----BEGIN CERTIFICATE-----\nMA==\n-----END CERTIFICATE-----\n";
  await Bun.write(ca, pem);
  const pin = `sha256/${"A".repeat(43)}=`;
  expect(
    hubOf({
      HUB_URL: "https://hub.lan",
      HUB_TOKEN: "ex",
      HUB_CA: ca,
      HUB_PIN: pin,
      HUB_CODEC: "cbor",
    }),
  ).toEqual({
    endpoint: "https://hub.lan",
    token: "ex",
    codec: cborCodec,
    ca: pem,
    pin,
  });
});
