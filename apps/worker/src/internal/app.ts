import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { worker, type Working } from "@corbits-experimental/core-service";
import type {
  DrivenPortName,
  Ports,
  Tools,
} from "@corbits-experimental/core-protocol";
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
// No tools port: the runs' own tools are all there are.
export function portsFrom(base: Omit<Wiring, "crypto">): Omit<
  Pick<Ports, DrivenPortName>,
  "tools"
> & {
  readonly tools: Tools | undefined;
} {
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
export async function createWorkerApp(env: Env): Promise<Working> {
  const module = (await import(
    Bun.resolveSync(required(env, "DIRECTORS"), process.cwd())
  )) as DirectorModule;
  const stack = new AsyncDisposableStack();
  try {
    const concurrency = numberOf(env, "CONCURRENCY");
    const { endpoint, ...hub } = hubOf(env);
    const { access, inference, ...ports } = portsFrom({ env, module, stack });
    const working = worker({
      ...hub,
      hub: endpoint,
      ...(concurrency === undefined ? {} : { concurrency }),
      uses: Object.values(module.directors),
      access,
      inference,
      adapters: { ...module.adapters, ...ports },
    });
    stack.defer(() => working[Symbol.asyncDispose]());
    let closed: Promise<void> | undefined;
    return {
      stopped: working.stopped,
      [Symbol.asyncDispose]: () => (closed ??= stack.disposeAsync()),
    };
  } catch (error) {
    await stack.disposeAsync();
    throw error;
  }
}
