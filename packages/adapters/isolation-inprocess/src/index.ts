import {
  heldTools,
  type HeldTools,
  type Tool,
} from "@corbits-experimental/core-adapter-kit";
import type {
  PortContext,
  SidecarId,
} from "@corbits-experimental/core-protocol";
import {
  aborted,
  envelopeHash as hashOf,
  failed,
  type Crypto,
  type Isolation,
  type PortResult,
} from "@corbits-experimental/core-protocol";

export interface IsolationInprocessOptions {
  crypto: Crypto;
  // The tools every sidecar runs, reading delivered material with
  // `credential`; none by default. Given as a read, it is made as each
  // sidecar starts, with the context of the start, so the local runtime or
  // a worker can give each run its own director's tools.
  tools?: readonly Tool[] | ((context: PortContext) => readonly Tool[]);
}

interface Sidecar {
  publicKey: string;
  privateKey: string;
  tools: HeldTools;
}

const unknownSidecar = (sidecarId: SidecarId): PortResult<never> =>
  failed({ message: `unknown sidecar ${sidecarId}`, code: "not-found" });

// Opened with the sidecar's own sealing public key as aad,
// so an envelope sealed for one sidecar fails for another.
async function openInto(
  port: Crypto,
  sidecar: Sidecar,
  input: { envelope: string; name: string },
  signal: AbortSignal,
): Promise<PortResult<{ envelopeHash: string }>> {
  const { envelope, name } = input;
  const envelopeHash = await hashOf(envelope);
  const { privateKey, publicKey: aad } = sidecar;
  try {
    await sidecar.tools.hold(name, envelopeHash, () =>
      port.open({ privateKey, envelope, aad }, signal),
    );
  } catch {
    if (signal.aborted) return aborted();
    return failed({
      message: "envelope does not open for this sidecar",
      code: "open-failed",
    });
  }
  return { ok: true, output: { envelopeHash } };
}

// A sidecar in this process, for local runs and tests: its tools are the
// kit's `heldTools`, as in a sidecar process run by `runSidecar`, and get
// the port's context besides.
export function createIsolationInprocess(
  options: IsolationInprocessOptions,
): Isolation {
  const { crypto: port, tools = [] } = options;
  const sidecars = new Map<SidecarId, Sidecar>();

  return {
    async start(_input, context, signal) {
      if (signal.aborted) return aborted();
      let keys: { publicKey: string; privateKey: string };
      try {
        keys = await port.generateSealingKeyPair(signal);
      } catch {
        if (signal.aborted) return aborted();
        return failed({
          message: "could not create the sidecar's keys",
          code: "start-failed",
        });
      }
      const sidecarId = `sidecar-${crypto.randomUUID()}`;
      const held = typeof tools === "function" ? tools(context) : tools;
      sidecars.set(sidecarId, { ...keys, tools: heldTools(held) });
      return { ok: true, output: { sidecarId, publicKey: keys.publicKey } };
    },

    deliver({ sidecarId, ...input }, _context, signal) {
      if (signal.aborted) return Promise.resolve(aborted());
      const sidecar = sidecars.get(sidecarId);
      if (sidecar === undefined)
        return Promise.resolve(unknownSidecar(sidecarId));
      return openInto(port, sidecar, input, signal);
    },

    async call({ sidecarId, call, grants }, context, signal) {
      if (signal.aborted) return aborted();
      const sidecar = sidecars.get(sidecarId);
      if (sidecar === undefined) return unknownSidecar(sidecarId);
      const result = await sidecar.tools.run(call, { context, grants, signal });
      if (signal.aborted && result.isError === true) return aborted();
      return { ok: true, output: { result } };
    },

    stop({ sidecarId }, _context, signal) {
      if (signal.aborted) return Promise.resolve(aborted());
      sidecars.get(sidecarId)?.tools.clear();
      sidecars.delete(sidecarId);
      return Promise.resolve({ ok: true, output: {} });
    },
  };
}
