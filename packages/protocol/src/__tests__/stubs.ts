// Minimal driven adapters, each just enough to pass its suite with the
// fixtures in conformance.test.ts, so a suite that asks for more than the
// protocol requires fails here before it fails an adapter.

import { open, seal, sealingPair } from "../conformance/stepped/envelope.ts";
import {
  aborted,
  envelopeHash,
  failed,
  type Access,
  type Inference,
  type Isolation,
  type PortInput,
  type PortOutput,
  type PortResult,
  type Secrets,
  type Tools,
  type Messaging,
} from "../index.ts";
import { driven } from "./guarded.ts";

const ok = <T>(output: T): PortResult<T> => ({ ok: true, output });

// A call's result for a tool the stub does not run.
const noSuchTool = (callId: string, message: string, content = message) =>
  ok({
    result: {
      callId,
      content,
      isError: true,
      error: { code: "not-found", message },
    },
  });
const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, thinking: 0 };

export const AGENT = "agent:conformance";
export const HANDLE = "conformance-handle";
const CREDENTIAL = "conformance-secret";

type Request = PortInput<"inference", "complete">;

export function userTurn(text: string): Request {
  return {
    source: { sourceId: "stub" },
    turns: [
      {
        role: "user",
        content: [{ type: "text", text }],
        at: "1970-01-01T00:00:00.000Z",
      },
    ],
    tools: [{ name: "echo", description: "Echoes", inputSchema: {} }],
  };
}

// Answers "call echo" with a tool call and anything else with "pong".
type Answer = PortResult<PortOutput<"inference", "complete">>;

export function stubInference(): Inference {
  return {
    complete: driven((input): Answer => {
      const [turn] = (input as Request).turns;
      const asked = turn?.content[0]?.type === "text" && turn.content[0].text;
      if (asked === "call echo") {
        const call = {
          type: "tool_call" as const,
          id: "call-1",
          name: "echo",
          arguments: { text: "hi" },
        };
        const asks = {
          role: "assistant" as const,
          content: [call],
          at: "1970-01-01T00:00:00.000Z",
        };
        return ok({ turn: asks, usage, stopReason: "tool-use" as const });
      }
      const text = { type: "text" as const, text: "pong" };
      const reply = {
        role: "assistant" as const,
        content: [text],
        at: "1970-01-01T00:00:00.000Z",
      };
      return ok({ turn: reply, usage, stopReason: "end" as const });
    }),
  };
}

export function stubTools(): Tools {
  return {
    run: driven((input) => {
      const { call } = input as PortInput<"tools", "run">;
      if (call.name !== "echo") {
        return noSuchTool(call.id, "unknown tool", "unknown");
      }
      return ok({ result: { callId: call.id, content: "echoed" } });
    }),
    list: driven(() =>
      ok({ tools: [{ name: "echo", description: "Echoes", inputSchema: {} }] }),
    ),
  };
}

export function stubMessaging(): Messaging {
  return {
    send: driven(() =>
      ok({ receipt: { messageId: "m-1", status: "queued" as const } }),
    ),
  };
}

export function stubAccess(): Access {
  return {
    decide: driven((input) => {
      const { agent } = input as PortInput<"access", "decide">;
      return ok({ decision: agent === AGENT ? "allow" : "deny" });
    }),
  };
}

function allowed(agent: string): boolean {
  return agent === AGENT;
}

export function stubSecrets(): Secrets {
  return {
    resolve: driven((input) => {
      const { handle, agent } = input as PortInput<"secrets", "resolve">;
      if (handle !== HANDLE)
        return failed({ code: "not-found", message: "unknown handle" });
      if (!allowed(agent))
        return failed({ code: "denied", message: "not allowed" });
      return ok({ credentialId: "cred-1", version: "1" });
    }),
    seal: (input, _context, signal) => {
      if (signal.aborted) return Promise.resolve(aborted());
      if (!allowed(input.agent)) {
        return Promise.resolve(
          failed({ code: "denied", message: "not allowed" }),
        );
      }
      if (input.version !== "1") {
        return Promise.resolve(
          failed({ code: "stale-version", message: "not the current one" }),
        );
      }
      const { recipientPublicKey: key } = input;
      const plaintext = new TextEncoder().encode(CREDENTIAL);
      return seal(key, plaintext, key).then(
        async (envelope) =>
          ok({ envelope, envelopeHash: await envelopeHash(envelope) }),
        () => failed({ code: "seal-failed", message: "could not seal" }),
      );
    },
  };
}

// A sidecar holds what it opened by name and runs one tool, `read`, that
// answers with the material under the name it is asked for.
export const READER = "read";

interface StubSidecar {
  keys: Awaited<ReturnType<typeof sealingPair>>;
  held: Map<string, string>;
}

export function stubIsolation(): Isolation {
  const sidecars = new Map<string, StubSidecar>();
  const refused = aborted();
  const unknown = failed({ code: "not-found", message: "no such sidecar" });
  return {
    start: async (_input, _context, signal) => {
      if (signal.aborted) return refused;
      const keys = await sealingPair();
      const sidecarId = `sidecar-${String(sidecars.size + 1)}`;
      sidecars.set(sidecarId, { keys, held: new Map() });
      return ok({ sidecarId, publicKey: keys.publicKey });
    },
    deliver: async ({ sidecarId, envelope, name }, _context, signal) => {
      if (signal.aborted) return refused;
      const sidecar = sidecars.get(sidecarId);
      if (!sidecar) return unknown;
      const { privateKey, publicKey } = sidecar.keys;
      const plain = await open(privateKey, envelope, publicKey).catch(
        () => null,
      );
      if (plain === null) {
        return failed({ code: "open-failed", message: "did not open" });
      }
      sidecar.held.set(name, new TextDecoder().decode(plain));
      return ok({ envelopeHash: await envelopeHash(envelope) });
    },
    call: ({ sidecarId, call }, _context, signal) => {
      if (signal.aborted) return Promise.resolve(refused);
      const sidecar = sidecars.get(sidecarId);
      if (!sidecar) return Promise.resolve(unknown);
      const name = call.arguments["name"];
      if (call.name !== READER || typeof name !== "string") {
        return Promise.resolve(noSuchTool(call.id, `no tool ${call.name}`));
      }
      const content = sidecar.held.get(name) ?? "";
      return Promise.resolve(ok({ result: { callId: call.id, content } }));
    },
    stop: ({ sidecarId }, _context, signal) => {
      if (signal.aborted) return Promise.resolve(refused);
      sidecars.delete(sidecarId);
      return Promise.resolve(ok({}));
    },
  };
}
