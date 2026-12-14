import { startRun, verifyLog, withIntegrity } from "../../index.ts";
import type { ExecutorFactory, LogStore, NewEvent } from "../../index.ts";
import { check, equal } from "./assert.ts";
import {
  eventsOf,
  listTools,
  ok,
  resolvesOnly,
  scriptedDirector,
  scriptedPorts,
  signalInput,
  type ExecutorFixture,
} from "./executor-support.ts";
import { stubIntegrity } from "./integrity-stub.ts";
import { fresh, live, type Case } from "./support.ts";

// Only the node seals. An executor sends its events bare,
// and the node's door links and proves each batch, so a log written by
// executors that hold no key verifies.
export const integrityExecutorCases: readonly Case<
  ExecutorFactory,
  ExecutorFixture
>[] = [
  {
    name: "startRun and the executor send every event bare, with no prev and no proof, and behind the node's door, withIntegrity as its logStore, which seals run.started as every other event, the log they write verifies",
    rules: ["integrity.seals.bare", "run.start.bare"],
    run: async (make, fixture) => {
      const scheme = stubIntegrity();
      const stores = await fixture.stores();
      const door = withIntegrity(stores.logStore, { scheme });
      const sent: NewEvent[] = [];
      const logStore: LogStore = {
        ...door,
        append: (req, signal) => {
          sent.push(...req.events);
          return door.append(req, signal);
        },
      };
      const ports = {
        ...scriptedPorts({ "tools.list": ok({ tools: [] }) }),
        ...stores,
        logStore,
      };
      const director = scriptedDirector({
        started: [listTools("i1")],
        go: [{ type: "complete" }],
      });
      const runId = fresh("run");
      const trigger = { type: "manual", payload: {} };
      const node = { ports, executorId: "hub" };
      const directorRef = director.ref;
      equal(
        await startRun(node, { runId, directorRef, trigger }),
        "started",
        "start",
      );
      const running = (name: string) =>
        make({ executorId: name, ports, directors: resolvesOnly(director) });
      equal((await running("exec-a").run(runId)).status, "idle", "first");
      await stores.inbox.push({ runId, input: signalInput("go") }, live());
      equal((await running("exec-b").run(runId)).status, "done", "second");
      const sealed = sent.filter(
        (e) => e.prev !== undefined || e.proof !== undefined,
      );
      equal(
        sealed.map((e) => e.kind),
        [],
        "events sent with prev or proof",
      );
      const events = await eventsOf(stores, runId);
      equal(sent[0]?.kind, "run.started", "the first event sent");
      check(events[0]?.prev !== undefined, "run.started is stored unlinked");
      const verdict = await verifyLog(events, { schemes: [scheme] });
      check(verdict.ok, `the log does not verify: ${JSON.stringify(verdict)}`);
    },
  },
];
