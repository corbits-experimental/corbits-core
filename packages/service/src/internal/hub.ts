import {
  createHub,
  type Caller,
  type ExecutorToken,
  type HubOptions,
  type Secret,
} from "@corbits-experimental/core-hub";
import type { Stores } from "@corbits-experimental/core";
import { reachOf, type AnyDirector } from "@corbits-experimental/core/node";
import { untilAsked, type Asked } from "./until-asked.ts";

type Allowed = Pick<ExecutorToken, "pools" | "scope"> &
  Secret & {
    readonly serves: readonly (AnyDirector | string)[];
  };
/** What a hub takes beside its stores and callers (`authenticate`, `integrity`, `transports`, ..) is as `createHub` has it. */
export interface ServeOptions
  extends Omit<HubOptions, "ports" | "tokens">, Asked {
  readonly stores: Stores;
  readonly port?: number;
  /** The address it listens on: only this machine's own, `127.0.0.1`, unless given. `"0.0.0.0"` lets other machines in. */
  readonly hostname?: string;
  /** Keeps every value apart from the log, so that a run's content can be erased. */
  readonly erasable?: boolean;
  /** The programs that may start runs and answer gates, by their names. */
  readonly operators?: Readonly<Record<string, Omit<Caller, "id"> & Secret>>;
  /** The workers by their names, and what each may work on: a definition, which stands for all it starts too, or a name. */
  readonly workers: Readonly<Record<string, Allowed>>;
}
export interface Hub extends AsyncDisposable {
  readonly url: string;
  /** Answers a request as the hub does, to put it behind a server that is there already. */
  fetch(request: Request): Promise<Response>;
  readonly stopped: Promise<void>;
}

const refsOf = (d: AnyDirector | string): string[] =>
  typeof d === "string" ? [d] : [...reachOf([d])].map(({ ref }) => ref);

function executors(workers: ServeOptions["workers"]): ExecutorToken[] {
  return Object.entries(workers).map(([id, { serves, ...who }]) => {
    const all = [...new Set(serves.flatMap((d) => refsOf(d)))];
    return Object.assign(who, { id, serves: all, spawns: all });
  });
}

/** Serves a hub over HTTP until it is disposed or the process is asked to end. */
export function hub({
  stores,
  port = 0,
  hostname = "127.0.0.1",
  erasable,
  operators = {},
  workers,
  signals = true,
  ...rest
}: ServeOptions): Hub {
  if (erasable && rest.spill) {
    throw new TypeError("hub: give erasable, or a spill of your own");
  }
  const node = createHub({
    ports: stores,
    ...rest,
    ...(erasable ? { spill: { over: 0 } } : {}),
    tokens: {
      operator: Object.entries(operators).map(([id, who]) =>
        Object.assign({ id }, who),
      ),
      executor: executors(workers),
    },
  });
  const fetch = (r: Request): Promise<Response> =>
    Promise.resolve(node.fetch(r));
  const server = Bun.serve({ port, hostname, idleTimeout: 60, fetch });
  const { promise: stopped, resolve } = Promise.withResolvers<void>();
  const { dispose } = untilAsked({ signals }, async () => {
    // The hub first: the claims it holds would keep the server open.
    await node[Symbol.asyncDispose]();
    await server.stop();
    resolve();
  });
  const at = hostname === "0.0.0.0" ? "127.0.0.1" : hostname;
  return {
    url: `http://${at}:${String(server.port)}`,
    fetch,
    stopped,
    [Symbol.asyncDispose]: dispose,
  };
}
