import {
  filledLog,
  runReport,
  type Event,
  type LogStore,
} from "@corbits-experimental/core-protocol";
import type { Node } from "../node/serve.ts";
import type { Door } from "../run/door.ts";
import { lowerStart } from "../run/start.ts";
import type { AnyDirector } from "../typed.ts";
import type { Assembled } from "./assemble.ts";
import type { Operator } from "./face.ts";
import type { Driven } from "./operator.ts";
import type { Stores } from "./stores.ts";

/** What a test holds of a runtime: whether time moves, and whether runs are at work. */
export interface Inside {
  readonly local: Operator;
  readonly node: Node;
}

const PAGE = 100;

// A run that no other started; its first event says so.
async function isRoot(store: LogStore, runId: string): Promise<boolean> {
  const [first] = await store.read({ runId, limit: 1 });
  if (first?.kind !== "run.started") return false;
  return (first.data.labels?.["run.root"] ?? runId) === runId;
}

/** The runs that no other started, the one that moved last at the end, page by page, however many a store gives at once. */
async function rootsIn(
  store: LogStore,
  query: Parameters<Door["list"]>[0],
  cursor?: string,
): Promise<string[]> {
  const page = await store.listRuns({
    limit: PAGE,
    ...query,
    ...(cursor === undefined ? {} : { cursor }),
  });
  if (page.runIds.length === 0) return [];
  const roots = await Promise.all(page.runIds.map((id) => isRoot(store, id)));
  const mine = page.runIds.filter((_, i) => roots[i]);
  const rest =
    page.cursor === undefined ? [] : await rootsIn(store, query, page.cursor);
  return [...new Set([...mine, ...rest])];
}

// Another process may hold the definition of a run.
const ELSEWHERE = undefined;

/** Drives a run whose caller says what it is of. What it began as stands before that. */
async function reported(
  { local, node }: Inside,
  id: string,
  d: AnyDirector | undefined,
): ReturnType<Door["report"]> {
  if (d && !node.definitions.isBound(id)) {
    const { directorRef, status } = (await local.state(id)).status;
    if (directorRef === d.ref && status === "running") {
      node.check(d);
      node.definitions.bind(id, d);
    }
  }
  const report = await local.run(id);
  if (report.status !== "running") node.definitions.forget(id);
  return report;
}

async function heldHere(
  { local, node }: Inside,
  id: string,
): Promise<AnyDirector | undefined> {
  const { directorRef: ref = "", directorHash: hash } = (await local.state(id))
    .status;
  try {
    return await node.definitions.of(id, { ref, hash });
  } catch {
    return ELSEWHERE;
  }
}

/** The runs of a runtime in this process. */
export function localDoor(
  inside: Inside,
  stateOf: Driven["stateOf"],
  under: Assembled,
  stores: Stores,
): Door {
  const { local, node } = inside;
  const log = filledLog(stores.logStore, stores.blobs);
  const report: Door["report"] = (id, d) => reported(inside, id, d);
  return {
    newId: under.executor.ids,
    isClosed: () => under.node.isClosed,
    report,
    warn: node.warn,
    hear: node.hear,
    began: (id) => node.definitions.began(id),
    holds: (id) => heldHere(inside, id),
    start: (d, input, o) => local.start(d, lowerStart(input, o)),
    drive: (id, d) => {
      // Whoever asks for its output hears of what goes wrong.
      void Promise.allSettled([report(id, d)]);
    },
    look: async (id) => ({
      ...runReport(await local.state(id)),
      gates: await local.gates({ runId: id }),
    }),
    state: stateOf,
    watch: (id, from = 1, signal): AsyncIterable<Event> =>
      local.watch(id, { from, ...(signal ? { signal } : {}) }),
    events: async (id, { from = 1, stored = false } = {}) => {
      const { runId = id } = (await local.state(id)).status;
      const store = stored ? stores.logStore : log;
      return store.read({ runId, fromSeq: from });
    },
    answer: (g, a) => local.answer(g, a),
    push: (id, i) => local.push(id, i),
    send: (id, m) => local.send(id, m),
    cancel: (id, reason, by) => local.cancel(id, { reason, ...by }),
    list: (q) => rootsIn(stores.logStore, q),
    delete: (id) => local.delete(id),
    bytes: (id, ...what) => local.bytes(id).open(...what),
    gates: (q) => local.gates(q),
  };
}
