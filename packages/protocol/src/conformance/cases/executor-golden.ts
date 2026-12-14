import {
  isInputEvent,
  isIntentEvent,
  isOutcomeEvent,
} from "../../internal/events/schema.ts";
import {
  type Command,
  type Event,
  type ExecutorFactory,
  type Inbox,
  type IntentEvent,
  type LogStore,
  type NewInput,
  type OutcomeEvent,
  type Director,
  type RunId,
  TERMINAL_KINDS,
} from "../../index.ts";
import { goldenLogs } from "../golden.ts";
import { equal } from "./assert.ts";
import {
  counterIds,
  normalize,
  resolvesOnly,
  scriptedPorts,
  type ExecutorFixture,
  type Handler,
} from "./executor-support.ts";
import { live, sleep, type Case } from "./support.ts";

// The golden logs replayed through the executor: a director
// that decides what the log recorded, ports that answer what it recorded,
// an inbox that hands over its inputs when the log reaches them. The
// executor must write the same log, event for event.

// What the director asked for that put this event in the log; undefined for
// what the executor appends on its own (the resolved director, a cancel's
// end, and after the end the stops of the run's sidecars).
function toCommand(event: Event): Command | undefined {
  if (isIntentEvent(event)) {
    const [, port, op] = event.kind.split(".");
    const { intentId, input } = (event as IntentEvent).data;
    return { type: "issue", port, op, input, intentId } as Command;
  }
  switch (event.kind) {
    case "director.resolved":
    case "run.cancelled":
      return undefined;
    case "run.completed":
      return { type: "complete", ...event.data };
    case "run.failed":
      return { type: "fail", error: event.data.error };
    default:
      return {
        type: "append",
        event: { kind: event.kind, data: event.data } as never,
      };
  }
}

// Decides by replaying the golden log: after each cause, issue the decisions
// and intents that follow it there, up to the next outcome or input.
function replayDirector(golden: readonly Event[]): Director {
  const [started, resolved] = golden;
  if (
    started?.kind !== "run.started" ||
    resolved?.kind !== "director.resolved"
  ) {
    throw new Error("no run.started and director.resolved");
  }
  return {
    ref: started.data.directorRef,
    hash: resolved.data.directorHash,
    decide: (state) => {
      const commands: Command[] = [];
      for (const event of golden.slice(state.head)) {
        if (isOutcomeEvent(event) || isInputEvent(event)) break;
        const command = toCommand(event);
        if (command) commands.push(command);
        if (TERMINAL_KINDS.has(event.kind)) break;
      }
      return commands;
    },
  };
}

function isAborted(outcome: OutcomeEvent): boolean {
  const { result } = outcome.data;
  return !result.ok && result.error.code === "aborted";
}

// Ports answer with the golden outcome for the next intent of their op, and
// an intent the golden log answers `aborted` answers only once aborted.
function replayHandlers(golden: readonly Event[]): Record<string, Handler> {
  const queues = new Map<string, OutcomeEvent[]>();
  for (const i of golden.filter((e) => isIntentEvent(e))) {
    const op = i.kind.slice("intent.".length);
    const answer = golden.find(
      (e): e is OutcomeEvent =>
        e.kind === `outcome.${op}` && e.causationId === i.id,
    );
    queues.set(op, [...(queues.get(op) ?? []), ...(answer ? [answer] : [])]);
  }
  return Object.fromEntries(
    [...queues.keys()].map((op) => [
      op,
      ((_input, signal) => {
        const next = queues.get(op)?.shift();
        if (!next) throw new Error(`no golden outcome left for ${op}`);
        if (!isAborted(next)) return Promise.resolve(next.data.result);
        return new Promise((resolve) => {
          signal.addEventListener("abort", () => resolve(next.data.result));
        });
      }) satisfies Handler,
    ]),
  );
}

// Hands over each golden input once the log has reached the point where the
// golden log recorded it.
function replayInbox(
  golden: readonly Event[],
  store: LogStore,
  runId: RunId,
): Inbox {
  const acked = new Set<string>();
  const due = async (signal?: AbortSignal): Promise<NewInput[]> => {
    signal?.throwIfAborted();
    const next = golden[await store.head({ runId }, signal)];
    if (!next || !isInputEvent(next)) return [];
    const input = { kind: next.kind, data: next.data } as NewInput;
    return acked.has(input.data.inputId) ? [] : [input];
  };
  return {
    push: () => Promise.resolve({ ok: true }),
    pull: ({ waitMs }, signal) => {
      const deadline = Date.now() + (waitMs ?? 0);
      // A stand-in may poll: it waits for the log to reach the input.
      const attempt = async (): Promise<NewInput[]> => {
        const ready = await due(signal);
        if (ready.length > 0 || Date.now() >= deadline) return ready;
        await sleep(1);
        return attempt();
      };
      return attempt();
    },
    ack: ({ inputIds }) => {
      for (const id of inputIds) acked.add(id);
      return Promise.resolve();
    },
    waiting: () => Promise.resolve([]),
    // Only a node listens, deletes and closes.
    listen: () => Promise.reject(new Error("unused")),
    delete: () => Promise.reject(new Error("unused")),
    close: () => Promise.reject(new Error("unused")),
  };
}

async function replay(
  make: ExecutorFactory,
  fixture: ExecutorFixture,
  golden: readonly Event[],
): Promise<Event[]> {
  const [first] = golden;
  if (first?.kind !== "run.started") throw new Error("no run.started");
  const { runId } = first;
  const { logStore, lease } = await fixture.stores();
  // The node's start, as the golden log recorded it.
  const { seq: _seq, ...started } = first;
  const appended = await logStore.append(
    {
      runId,
      expectedSeq: 0,
      lease: first.actor.lease,
      events: [started],
    },
    live(),
  );
  if (!appended.ok) throw new Error(appended.error);
  const director = replayDirector(golden);
  const executor = make({
    executorId: "executor-a",
    ports: {
      ...scriptedPorts(replayHandlers(golden)),
      logStore,
      lease,
      inbox: replayInbox(golden, logStore, runId),
    },
    directors: resolvesOnly(director),
    ids: counterIds("golden"),
  });
  equal((await executor.run(runId)).status, "done", "status");
  return logStore.read({ runId }, live());
}

// Whether an executor ended the run, as the node that started it did not.
// One the node ended (its work waited past its bound)
// has its end for no executor to replay: `settleUnserved` writes it.
const executorEnded = (golden: readonly Event[]): boolean =>
  golden.some(
    (event) =>
      TERMINAL_KINDS.has(event.kind) &&
      event.actor.executorId !== golden[0]?.actor.executorId,
  );

// What an executor writes of a golden log: none of what the node adds at
// its door (the seal, the listing of the values it spilled) nor its
// records of an erasure. Bytes a value names are the writer's own.
const executorPart = (golden: readonly Event[]): Event[] =>
  golden
    .filter((event) => event.kind !== "values.erased")
    .map(({ prev: _prev, proof: _proof, blobs, ...event }) => {
      const named = (blobs ?? []).filter((b) => b.mediaType !== undefined);
      const listed = named.length > 0 ? { blobs: named } : {};
      return Object.assign(event, listed) as Event;
    });

export const executorGoldenCases: readonly Case<
  ExecutorFactory,
  ExecutorFixture
>[] = Object.entries(goldenLogs)
  .filter(([, golden]) => executorEnded(golden))
  .map(([name, golden]) => ({
    name: `the executor replays golden log ${name}, reproducing it event for event`,
    rules: ["port.suites.golden.executor"],
    run: async (make, fixture) => {
      const written = executorPart(golden);
      equal(
        normalize(await replay(make, fixture, written)),
        normalize(written),
        name,
      );
    },
  }));
