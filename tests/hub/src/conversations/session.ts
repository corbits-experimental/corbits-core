// A hub conversation's session with its target (target.ts): the hub open
// now, its configuration and its clock, as the hub testee (hub-testee.ts)
// and the control channel another language's runner speaks (control.ts)
// both drive it.

import type { Credential, HubConfig, HubTarget, OpenHub } from "./target.ts";
import type { HubFaults, StoreCall } from "./faults.ts";

type Named = Omit<Credential, "token"> & { readonly token?: string };

const DEFAULTS: Readonly<Record<string, Named>> = {
  operator: { role: "operator", id: "operator", erase: true },
  alice: { role: "operator", id: "alice" },
  exec: { role: "executor", id: "exec", serves: ["*"] },
};

export const START = "2026-01-01T00:00:00.000Z";
const STORES = ["log-store", "lease", "inbox", "blobs"] as const;

// What a `configure` call gives.
export interface Configure {
  readonly credentials?: Readonly<Record<string, Named>>;
  readonly spill?: { readonly over?: number };
  readonly maxBlobBytes?: number;
  readonly faults?: HubFaults;
  readonly processes?: number;
  readonly integrity?: "links" | "signs";
  readonly maxUnreadBytes?: number;
}

function configOf(clock: string, given: Configure = {}): HubConfig {
  const named = { ...DEFAULTS, ...given.credentials };
  const credentials = Object.fromEntries(
    Object.entries(named).map(([name, c]) => [
      name,
      { ...c, token: c.token ?? `${name}-token-0123456789abcdef` },
    ]),
  );
  const { spill, maxBlobBytes, faults, processes } = given;
  const { integrity, maxUnreadBytes } = given;
  return {
    clock,
    credentials,
    ...(spill ? { spill } : {}),
    ...(maxBlobBytes ? { maxBlobBytes } : {}),
    ...(faults ? { faults } : {}),
    ...(processes ? { processes } : {}),
    ...(integrity ? { integrity } : {}),
    ...(maxUnreadBytes ? { maxUnreadBytes } : {}),
  };
}

// `inbox-pull` as the store and method the target calls, `inbox.pull`.
export function storeOp(op: string): string | undefined {
  const store = STORES.find((s) => op.startsWith(`${s}-`));
  if (store === undefined) return undefined;
  const method = op
    .slice(store.length + 1)
    .replaceAll(/-([a-z])/gu, (_, c: string) => c.toUpperCase());
  return `${store}.${method}`;
}

// What a store answered, as JSON: absent values dropped.
const canonical = (value: unknown): unknown =>
  value === undefined ? null : (JSON.parse(JSON.stringify(value)) as unknown);

export class HubSession {
  private hub: OpenHub | undefined;
  private now = Date.parse(START);
  config: HubConfig = configOf(START);

  constructor(private readonly target: HubTarget) {}

  get open(): OpenHub {
    if (this.hub === undefined) throw new Error("no hub is open");
    return this.hub;
  }

  get time(): number {
    return this.now;
  }

  // A fresh hub at `clock`, on the default credentials.
  async start(clock = START): Promise<void> {
    this.now = Date.parse(clock);
    await this.configure();
  }

  // The hub opened again, configured as `given` says, at the clock's time.
  async configure(given?: Configure): Promise<void> {
    await this.hub?.close();
    this.config = configOf(new Date(this.now).toISOString(), given);
    this.hub = await this.target(this.config);
  }

  advance(ms: number): void {
    this.now += ms;
    this.open.advance(ms);
  }

  // The token of the credential `name`, as every one is minted unless given.
  tokenOf(name: string): string {
    const minted = `${name}-token-0123456789abcdef`;
    return this.config.credentials[name]?.token ?? minted;
  }

  // What the hub asked of its stores since this was last read.
  storeCalls(): StoreCall[] {
    return this.open.storeCalls();
  }

  revoke(name: string): void {
    this.open.revoke(name);
  }

  // A store operation past the door, or undefined for no such operation;
  // `bytes`, when the step gives them, are the operation's byte stream (a
  // put's), so a row can hold the store's bytes without the HTTP door.
  async store(
    op: string,
    input: unknown,
    bytes?: Uint8Array,
  ): Promise<{ answer: unknown } | undefined> {
    const named = storeOp(op);
    if (named === undefined) return undefined;
    const given =
      bytes === undefined
        ? input
        : { ...(input as object), bytes: new Blob([bytes]).stream() };
    return { answer: canonical(await this.open.port(named, given)) };
  }

  async close(): Promise<void> {
    await this.hub?.close();
    this.hub = undefined;
  }
}
