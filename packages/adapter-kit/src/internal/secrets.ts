import {
  aborted,
  envelopeHash,
  failed,
  type Crypto,
  type PortOutput,
  type PortResult,
  type Secrets,
} from "@corbits-experimental/core-protocol";

// A credential as its store answers for it.
export interface StoredSecret {
  readonly value: string | Uint8Array;
  readonly version: string;
}

export interface StoreHandle {
  // The agents that may resolve it or have it sealed; `"*"` is any.
  readonly allow: readonly string[];
  // The credential it names; the handle itself by default.
  readonly credentialId?: string;
}

export interface SecretsFromStoreOptions<H extends StoreHandle> {
  readonly crypto: Crypto;
  readonly handles: Readonly<Record<string, H>>;
  // Reads the current value and version of a handle from the store.
  read(handle: H, signal: AbortSignal): Promise<PortResult<StoredSecret>>;
}

const refuse = (code: string, message: string): Promise<PortResult<never>> =>
  Promise.resolve(failed({ message, code, retryable: false }));

// `secrets.seal`'s output: an envelope for the recipient with aad = its
// public key, and its hash.
async function seal(
  crypto: Crypto,
  value: string | Uint8Array,
  recipientPublicKey: string,
  signal: AbortSignal,
): Promise<PortResult<PortOutput<"secrets", "seal">>> {
  const plaintext =
    typeof value === "string" ? new TextEncoder().encode(value) : value;
  const aad = recipientPublicKey;
  let envelope: string;
  try {
    envelope = await crypto.seal(
      { recipientPublicKey, plaintext, aad },
      signal,
    );
  } catch {
    if (signal.aborted) return aborted();
    // The crypto error may quote its input; never let it near the log.
    return refuse("seal-failed", "could not seal for this recipient");
  }
  return {
    ok: true,
    output: { envelope, envelopeHash: await envelopeHash(envelope) },
  };
}

// A secrets port over a store (memory, the environment, Infisical, Vault):
// an unknown handle is `not-found` and an agent it does not allow
// `denied`, both before any read, so they cost the store nothing; seal
// reads the value again and refuses a version that rotated since resolve
// (`stale-version`).
export function createSecretsFromStore<H extends StoreHandle>(
  options: SecretsFromStoreOptions<H>,
): Secrets {
  const entries = Object.entries(options.handles);
  const byHandle = new Map(entries);
  const byCredential = new Map(
    entries.map(([k, h]) => [h.credentialId ?? k, h]),
  );
  const read = (
    from: Map<string, H>,
    id: string,
    agent: string,
    signal: AbortSignal,
  ): Promise<PortResult<StoredSecret>> => {
    if (signal.aborted) return Promise.resolve(aborted());
    const handle = from.get(id);
    if (handle === undefined) return refuse("not-found", `no credential ${id}`);
    if (!handle.allow.includes(agent) && !handle.allow.includes("*")) {
      return refuse("denied", `${agent} may not use ${id}`);
    }
    return options.read(handle, signal);
  };
  return {
    async resolve({ handle, agent }, _context, signal) {
      const stored = await read(byHandle, handle, agent, signal);
      if (!stored.ok) return stored;
      const credentialId = byHandle.get(handle)?.credentialId ?? handle;
      const { version } = stored.output;
      return { ok: true, output: { credentialId, version } };
    },
    // The same allow-list as resolve, so an agent refused the handle
    // cannot have its value sealed by naming the credential directly.
    async seal(input, _context, signal) {
      const { credentialId, version, recipientPublicKey, agent } = input;
      const stored = await read(byCredential, credentialId, agent, signal);
      if (!stored.ok) return stored;
      if (stored.output.version !== version) {
        const message = `${credentialId} is not at version ${version}`;
        return refuse("stale-version", message);
      }
      return seal(
        options.crypto,
        stored.output.value,
        recipientPublicKey,
        signal,
      );
    },
  };
}
