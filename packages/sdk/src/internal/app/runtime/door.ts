import type { Operator } from "../../local/face.ts";
import type { Driven } from "../../local/runtime.ts";
import type { Stores } from "../../local/stores.ts";
import {
  filledLog,
  runReport,
  type Event,
} from "@corbits-experimental/core-protocol";
import type { Node } from "../node/serve.ts";
import type { Door } from "../run/door.ts";
import { lowerStart } from "../run/start.ts";
import type { AnyDirector } from "../typed.ts";
import { rootsIn } from "./listed.ts";

export interface Here {
  readonly local: Operator;
  readonly stateOf: Driven["stateOf"];
  readonly node: Node;
  readonly stores: Stores;
  readonly newId: () => string;
  readonly isClosed: () => boolean;
}

// Another process may hold the definition of a run.
const ELSEWHERE = undefined;

/** Drives a run whose caller says what it is of. What it began as stands before that. */
async function reported(
  { local, node }: Here,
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

/** The runs of a runtime in this process. */
export function localDoor(here: Here): Door {
  const { local, node, stores, newId, isClosed } = here;
  const log = filledLog(stores.logStore, stores.blobs);
  const report: Door["report"] = (id, d) => reported(here, id, d);
  return {
    newId,
    isClosed,
    report,
    warn: node.warn,
    hear: node.hear,
    began: (id) => node.definitions.began(id),
    holds: async (id) => {
      const { directorRef: ref = "", directorHash: hash } = (
        await local.state(id)
      ).status;
      try {
        return await node.definitions.of(id, { ref, hash });
      } catch {
        return ELSEWHERE;
      }
    },
    start: (d, input, o) => local.start(d, lowerStart(input, o)),
    drive: (id, d) => {
      // Whoever asks for its output hears of what goes wrong.
      void Promise.allSettled([report(id, d)]);
    },
    look: async (id) => ({
      ...runReport(await local.state(id)),
      gates: await local.gates({ runId: id }),
    }),
    state: (id, d) => here.stateOf(id, d),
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
