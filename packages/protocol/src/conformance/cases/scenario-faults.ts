import type { FaultMode } from "../scenarios.ts";

// The stores and lease of a scenario's world as a `fault` step leaves them
// (spec: scenario.step.fault): from that
// step on, each `port.op` it names answers as it always does, rejects as a
// service out of reach, or hangs until its signal aborts, then rejects. A
// faulted call never reaches the world, so it is not recorded, and a
// hanging one is never in flight at a rest.

const unreachable = (): Error => new Error("unreachable");

export class Faults {
  private readonly modes = new Map<string, FaultMode>();

  set(faults: Readonly<Record<string, FaultMode>>): void {
    for (const [name, mode] of Object.entries(faults)) {
      this.modes.set(name, mode);
    }
  }

  // `port`, each of its ops answering as its fault, if any, says.
  wrap<T extends object>(port: T, name: string): T {
    return new Proxy(port, {
      get: (object, key): unknown => {
        const value: unknown = Reflect.get(object, key, object);
        if (typeof value !== "function") return value;
        const op = value.bind(object) as (...args: unknown[]) => unknown;
        return (...args: unknown[]): unknown => {
          const mode = this.modes.get(`${name}.${String(key)}`);
          if (mode === "rejects") return Promise.reject(unreachable());
          if (mode === "hangs") return hung(args.at(-1));
          if (typeof mode === "object") return Promise.resolve(mode.result);
          if (mode === "owed") return owing(op(...args));
          return op(...args);
        };
      },
    });
  }
}

// An append the store took, whose node then failed a duty it creates.
async function owing(appended: unknown): Promise<unknown> {
  const result = (await appended) as { ok: boolean };
  return result.ok ? { ...result, owed: true } : result;
}

// Rejects once `signal` aborts, and never otherwise.
function hung(signal: unknown): Promise<never> {
  return new Promise((_, reject) => {
    if (signal instanceof AbortSignal) {
      signal.addEventListener("abort", () => reject(unreachable()));
    }
  });
}
