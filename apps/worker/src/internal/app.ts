import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import type {
  DrivenPortName,
  Ports,
} from "@corbits-experimental/core-protocol";
import { createWorker, type Worker } from "@corbits-experimental/core-worker";
import { required, type Env } from "@corbits-experimental/core-adapter-kit";
import {
  choose,
  hubOf,
  numberOf,
  type DirectorModule,
  type Wiring,
} from "./env.ts";
import { ACCESS } from "./access.ts";
import { inferenceFrom } from "./inference.ts";
import { ISOLATION, MESSAGING } from "./infra.ts";
import { SECRETS } from "./secrets.ts";
import { TOOLS } from "./tools.ts";

// The driven ports the environment chooses (README.md), one variable each.
export function portsFrom(
  base: Omit<Wiring, "crypto">,
): Pick<Ports, DrivenPortName> {
  const wiring = { ...base, crypto: createCryptoWebcrypto() };
  const messaging = choose(wiring, "MESSAGING", MESSAGING);
  return {
    inference: inferenceFrom(wiring),
    tools: choose({ ...wiring, messaging }, "TOOLS", TOOLS),
    access: choose(wiring, "ACCESS", ACCESS),
    secrets: choose(wiring, "SECRETS", SECRETS),
    isolation: choose(wiring, "ISOLATION", ISOLATION),
    messaging,
  };
}

// The worker wired from `env` alone (README.md): the module DIRECTORS names
// supplies the directors, and for the scripted and local adapters the script
// and the tools. Disposing it disposes the worker, then the adapters that
// own processes or connections.
export async function createWorkerApp(env: Env): Promise<Worker> {
  const module = (await import(
    Bun.resolveSync(required(env, "DIRECTORS"), process.cwd())
  )) as DirectorModule;
  const stack = new AsyncDisposableStack();
  try {
    const concurrency = numberOf(env, "CONCURRENCY");
    const worker = createWorker({
      ...hubOf(env),
      ...(concurrency === undefined ? {} : { concurrency }),
      directors: Object.values(module.directors),
      ports: { ...module.adapters, ...portsFrom({ env, module, stack }) },
    });
    stack.defer(() => worker[Symbol.asyncDispose]());
    // SIGTERM and the end of `await using` may both dispose it.
    let closed: Promise<void> | undefined;
    return {
      stopped: worker.stopped,
      [Symbol.asyncDispose]: () => (closed ??= stack.disposeAsync()),
    };
  } catch (error) {
    await stack.disposeAsync();
    throw error;
  }
}
