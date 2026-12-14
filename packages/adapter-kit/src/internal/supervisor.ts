import {
  aborted,
  failed,
  type Isolation,
  type PortResult,
  type SidecarId,
  type SidecarSpec,
} from "@corbits-experimental/core-protocol";
import { raceAbort } from "./fault.ts";
import {
  Sidecar,
  unknownSidecar,
  type LaunchSidecar,
  type SidecarTimes,
} from "./sidecar.ts";

export interface IsolationFromLauncherOptions extends SidecarTimes {
  launch: LaunchSidecar;
}

type Stopped = PortResult<Record<string, never>>;

// Launches a sidecar and waits for its hello; on success it is registered
// under a freshly minted id.
async function startOne(
  options: IsolationFromLauncherOptions,
  spec: SidecarSpec,
  signal: AbortSignal,
): Promise<
  PortResult<{ sidecarId: SidecarId; sidecar: Sidecar; publicKey: string }>
> {
  let sidecar: Sidecar;
  try {
    sidecar = new Sidecar(options.launch(spec), options);
  } catch (error) {
    return failed({
      message: `could not launch: ${String(error)}`,
      code: "start-failed",
      retryable: false,
    });
  }
  const publicKey = await sidecar.hello(signal);
  if (publicKey === undefined) {
    await sidecar.terminate();
    if (signal.aborted) return aborted();
    return failed({
      message: "the sidecar did not report its key",
      code: "start-failed",
      retryable: false,
    });
  }
  const sidecarId = `sidecar-${crypto.randomUUID()}`;
  return { ok: true, output: { sidecarId, sidecar, publicKey } };
}

// The live sidecars by id, and the ids stopped, kept so a repeated stop
// agrees with the first instead of failing.
class Registry {
  readonly live = new Map<SidecarId, Sidecar>();
  readonly #stopped = new Set<SidecarId>();

  async stop(sidecarId: SidecarId): Promise<Stopped> {
    const sidecar = this.live.get(sidecarId);
    if (sidecar === undefined) {
      return this.#stopped.has(sidecarId)
        ? { ok: true, output: {} }
        : unknownSidecar(sidecarId);
    }
    this.live.delete(sidecarId);
    this.#stopped.add(sidecarId);
    await sidecar.stop();
    return { ok: true, output: {} };
  }

  // What a delivery or call does with a live sidecar, or why it cannot.
  to<T>(
    sidecarId: SidecarId,
    signal: AbortSignal,
    use: (sidecar: Sidecar) => Promise<PortResult<T>>,
  ): Promise<PortResult<T>> {
    if (signal.aborted) return Promise.resolve(aborted());
    const sidecar = this.live.get(sidecarId);
    return sidecar === undefined
      ? Promise.resolve(unknownSidecar(sidecarId))
      : use(sidecar);
  }

  async stopAll(): Promise<void> {
    const live = [...this.live.values()];
    this.live.clear();
    await Promise.all(live.map((sidecar) => sidecar.stop()));
  }
}

// The isolation port over a launcher: the registry of live sidecars, the
// hello handshake, minted ids, and the unknown, aborted and repeated cases
// every launcher shares. Disposing stops every sidecar still running.
export function createIsolationFromLauncher(
  options: IsolationFromLauncherOptions,
): Isolation & AsyncDisposable {
  const sidecars = new Registry();
  return {
    async start({ spec }, _context, signal) {
      if (signal.aborted) return aborted();
      const started = await startOne(options, spec, signal);
      if (!started.ok) return started;
      const { sidecarId, sidecar, publicKey } = started.output;
      sidecars.live.set(sidecarId, sidecar);
      return { ok: true, output: { sidecarId, publicKey } };
    },
    deliver: ({ sidecarId, envelope, name }, _context, signal) =>
      sidecars.to(sidecarId, signal, (s) => s.deliver(envelope, name, signal)),
    call: ({ sidecarId, call, grants }, context, signal) =>
      sidecars.to(sidecarId, signal, (s) =>
        s.call(call, grants, context, signal),
      ),
    stop: ({ sidecarId }, _context, signal) =>
      signal.aborted
        ? Promise.resolve(aborted())
        : raceAbort(signal, sidecars.stop(sidecarId)),
    [Symbol.asyncDispose]: () => sidecars.stopAll(),
  };
}
