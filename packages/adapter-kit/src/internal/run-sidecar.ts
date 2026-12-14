// The sidecar end of the sidecar wire: `runSidecar` for a sidecar command
// of one's own, and the kit's reference sidecar, `runSidecar` with no tools,
// as source text (`sidecarChildSource`) for a process or container without
// the kit. So that source runs, each function here and in handlers.ts refers
// only to globals and to the others by name.

import type {
  GrantRef,
  PortContext,
  ToolCall,
} from "@corbits-experimental/core-protocol";
import {
  answerCall,
  heldTools,
  RESULT_KEYS,
  type HeldTools,
  resultOf,
  type Tool,
} from "./handlers.ts";

// One control-channel message on stdout.
function reply(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

// §4.5: the lowercase hex SHA-256 of the envelope string.
async function hashOf(envelope: string): Promise<string> {
  const bytes = new TextEncoder().encode(envelope);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex();
}

// §4.5's envelope, opened with aad = this sidecar's own public key, so an
// envelope sealed for another recipient or another purpose does not open.
async function openEnvelope(
  privateKey: CryptoKey,
  publicKey: string,
  envelope: string,
): Promise<Uint8Array> {
  const { subtle } = crypto;
  const bytes = Uint8Array.fromBase64(envelope);
  const epk = bytes.slice(0, 32);
  const peer = await subtle.importKey(
    "raw",
    epk,
    { name: "X25519" },
    false,
    [],
  );
  const shared = await subtle.deriveBits(
    { name: "X25519", public: peer },
    privateKey,
    256,
  );
  const hkdf = await subtle.importKey("raw", shared, "HKDF", false, [
    "deriveKey",
  ]);
  const info = new TextEncoder().encode("intx-seal-v1");
  const key = await subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: epk, info },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
  const iv = bytes.slice(32, 44);
  const additionalData = new TextEncoder().encode(publicKey);
  const plain = await subtle.decrypt(
    { name: "AES-GCM", iv, additionalData },
    key,
    bytes.slice(44),
  );
  return new Uint8Array(plain);
}

// A control-channel message from the adapter, as far as this sidecar reads
// it; the adapter checked the call it sends.
interface Message {
  type?: unknown;
  envelope?: unknown;
  name?: unknown;
  id?: unknown;
  call?: ToolCall;
  grants?: GrantRef[];
  context?: PortContext;
}

// A `call`, run by the held tools and answered by its id.
function runCall(
  sidecar: HeldTools,
  message: Message,
  signal: AbortSignal,
): void {
  const { id, call, context, grants = [] } = message;
  if (typeof id !== "string" || call === undefined || context === undefined) {
    return;
  }
  void sidecar.run(call, { grants, context, signal }).then((result) => {
    reply({ type: "result", id, result });
  });
}

export interface RunSidecarOptions {
  // A handler reads delivered material with `credential`, and the call's
  // `context` as the adapter sent it.
  tools: readonly Tool[];
}

// The sidecar side of §4.7 over this process's stdin and stdout: hello with
// a fresh key, each delivery opened and held by its name, each call run by
// `tools` (concurrently, each answered by its id), and on stop or a closed
// stdin everything held discarded and the process exited with 0.
export async function runSidecar(options: RunSidecarOptions): Promise<void> {
  // Not extractable: the private key never exists outside WebCrypto, so it
  // cannot leak through a log or a dump of this process's strings.
  const x25519: { name: string } = { name: "X25519" };
  const keys = (await crypto.subtle.generateKey(x25519, false, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const publicKey = new Uint8Array(
    await crypto.subtle.exportKey("raw", keys.publicKey),
  ).toBase64();
  // Opened material lives only here, for the tools; never in the
  // environment, which children inherit.
  const sidecar = heldTools(options.tools);
  const stopping = new AbortController();
  reply({ type: "hello", publicKey });
  for await (const line of console) {
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      continue;
    }
    const { type, envelope, name } = message;
    if (type === "stop") break;
    if (type === "call") runCall(sidecar, message, stopping.signal);
    if (
      type === "deliver" &&
      typeof envelope === "string" &&
      typeof name === "string"
    ) {
      const envelopeHash = await hashOf(envelope);
      try {
        await sidecar.hold(name, envelopeHash, () =>
          openEnvelope(keys.privateKey, publicKey, envelope),
        );
        reply({ type: "delivered", envelopeHash });
      } catch {
        reply({ type: "refused", envelopeHash, message: "does not open here" });
      }
    }
  }
  stopping.abort();
  sidecar.clear();
  process.exit(0);
}

// The reference sidecar as JavaScript source, for `bun -e` or a file in an
// image: Bun's own transpilation of the functions above, so what runs is
// the type-checked code.
export function sidecarChildSource(): string {
  const parts = [
    reply,
    hashOf,
    openEnvelope,
    resultOf,
    answerCall,
    heldTools,
    runCall,
    runSidecar,
  ];
  const keys = `const RESULT_KEYS = ${JSON.stringify(RESULT_KEYS)};`;
  return `${[keys, ...parts.map(String)].join("\n")}\nawait runSidecar({ tools: [] });\n`;
}
