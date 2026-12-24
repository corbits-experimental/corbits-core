import {
  createHubClient,
  type HubClient,
  type HubClientOptions,
} from "@corbits-experimental/core-client";
import {
  Failed,
  type Runs,
  type StartOptions,
} from "@corbits-experimental/core";
import {
  lowerStart,
  reaching,
  runsOf,
  speaking,
  toConsole,
  type Door,
} from "@corbits-experimental/core/node";
import type { RunState } from "@corbits-experimental/core-protocol";

/** The runs of a hub, with the face a runtime has. */
export interface Connected extends Runs<Omit<StartOptions, "principal">> {
  /** The hub's client underneath, for what only an operator does: erase, delete, list every run, see who serves what. */
  readonly operator: HubClient;
}

// A hub writes down whose token asked, and nobody else's name.
const asToken = <O extends object>(o: O): O => {
  if (!("principal" in o) || o.principal === undefined) return o;
  throw new Failed({
    code: "principal-at-hub",
    message:
      "a hub writes down whose token asks, so there is no principal to give: connect with that person's token",
  });
};

async function rootsAt(
  client: HubClient,
  query: Parameters<Door["list"]>[0],
  cursor?: string,
): Promise<string[]> {
  const page = await client.runs({
    ...query,
    ...(cursor === undefined ? {} : { cursor }),
  });
  if (page.runs.length === 0) return [];
  const mine = page.runs.flatMap(({ runId, labels }) =>
    runId !== undefined && (labels?.["run.root"] ?? runId) === runId
      ? [runId]
      : [],
  );
  const rest =
    page.cursor === undefined ? [] : await rootsAt(client, query, page.cursor);
  return [...new Set([...mine, ...rest])];
}

// The runs of a hub: its workers go on with them, and nobody has to be told.
const hubDoor = (client: HubClient, warn: Door["warn"]): Door => ({
  warn,
  othersWork: true,
  began: () => false,
  newId: () => crypto.randomUUID(),
  isClosed: () => false,
  drive: () => {
    // A worker does.
  },
  start: async (d, input, o) => {
    const runId = await client.start(d.ref, lowerStart(input, asToken(o)));
    return runId;
  },
  report: (id) => client.run(id),
  look: (id) => client.state(id),
  state: async (id) => (await client.state(id)).state as unknown as RunState,
  watch: (id, from = 1, signal) =>
    client.stream(id, { from, ...(signal ? { signal } : {}) }),
  events: (id, o) => client.events(id, o),
  answer: async (g, a) => {
    await client.answer(g, asToken(a));
  },
  push: (id, i) => client.push(id, i),
  send: (id, m) => client.send(id, m),
  cancel: async (id, reason, by) => {
    await client.cancel(id, { reason, ...asToken(by) });
  },
  list: (q) => rootsAt(client, q),
  delete: (id) => client.delete(id),
  bytes: (id, ...what) => client.bytes(id).open(...what),
  gates: (q) => client.gates(q),
});

/** What a client takes, beside how each call reaches the hub (`insecure`, `ca`, `pin`, `fetch`), which is as a worker has it. */
export interface ConnectOptions extends Omit<HubClientOptions, "endpoint"> {
  /** `https:`, or `http:` on this machine, unless `insecure`. */
  readonly hub: string;
  /** Told what a wait is for, where it lasts: `console.warn` unless given. */
  readonly onWarning?: (message: string) => void;
}

export function connect({
  hub: endpoint,
  onWarning = toConsole,
  ...given
}: ConnectOptions): Connected {
  const fetch = reaching(endpoint, given.fetch);
  const client = speaking(createHubClient({ ...given, endpoint, fetch }));
  return { ...runsOf(hubDoor(client, onWarning)), operator: client };
}
