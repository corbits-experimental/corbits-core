import type { NewEvent } from "../../internal/events/schema.ts";
import type { RunId } from "../../internal/shapes/ids.ts";
import type { IntegrityScheme } from "../../internal/integrity/scheme.ts";
import { withIntegrity } from "../../internal/integrity/store.ts";
import { verifyLog } from "../../internal/integrity/verify.ts";
import type { LogStore } from "../../internal/ports/log-store.ts";
import { equal, rejects } from "./assert.ts";
import { memoryStore } from "./integrity-store.ts";
import { batch } from "./log-store-events.ts";
import { fresh, live, type Case } from "./support.ts";

// The node's door in front of a store, `withIntegrity`,
// under every scheme: it seals what writers send bare and refuses a batch
// that arrives sealed before the store sees it.

// Above 1, so a stale writer has a lower lease to hold.
const LEASE = 2;

const append = (
  store: LogStore,
  runId: RunId,
  expectedSeq: number,
  events: NewEvent[],
) => store.append({ runId, expectedSeq, lease: LEASE, events }, live());

// `scheme`, with every seal counted.
function counted(scheme: IntegrityScheme): {
  scheme: IntegrityScheme;
  seals: () => number;
} {
  let seals = 0;
  const wrapped: IntegrityScheme = {
    id: scheme.id,
    ...(scheme.key === undefined ? {} : { key: scheme.key }),
    seal: (head, events, signal) => {
      seals += 1;
      return scheme.seal(head, events, signal);
    },
    verify: (head, events, signal) => scheme.verify(head, events, signal),
  };
  return { scheme: wrapped, seals: () => seals };
}

// `scheme` sealing as a randomized signature does: the same events sealed
// twice differ.
function randomized(scheme: IntegrityScheme): IntegrityScheme {
  return {
    ...counted(scheme).scheme,
    seal: async (head, events, signal) =>
      (await scheme.seal(head, events, signal)).map((event) =>
        Object.assign(event, {
          proof: { key: "random", sig: crypto.randomUUID() },
        }),
      ),
  };
}

const stored = async (store: LogStore, runId: RunId): Promise<NewEvent[]> =>
  (await store.read({ runId }, live())).map(({ seq: _seq, ...e }) => e);

export const doorCases: readonly Case<IntegrityScheme>[] = [
  {
    name: "withIntegrity seals each bare batch with `scheme.seal` after the event at its `expectedSeq` and hands it to the store, keeping everything else of each event as given, passes a fencing append to the store, and answers with the head alone",
    rules: [
      "integrity.door.seals",
      "integrity.door.passes.fencing",
      "integrity.scheme.seal-keeps",
    ],
    run: async (scheme) => {
      const inner = memoryStore();
      const store = withIntegrity(inner, { scheme });
      const runId = fresh("run");
      const [a, b] = [batch(runId, LEASE, 2), batch(runId, LEASE, 1)];
      equal(await append(store, runId, 0, a), { ok: true, head: 2 }, "1st");
      equal(await append(store, runId, 0, []), { ok: true, head: 2 }, "fence");
      equal(await append(store, runId, 2, b), { ok: true, head: 3 }, "2nd");
      const events = await inner.read({ runId }, live());
      const bare = events.map(
        ({ seq: _seq, prev: _prev, proof: _proof, ...e }) => e,
      );
      equal(bare, [...a, ...b], "stored, but for the seal");
      const verdict = await verifyLog(events, { schemes: [scheme] });
      equal(
        verdict,
        { ok: true, scheme: scheme.id, signers: events.map(() => scheme.key) },
        "the sealed log",
      );
    },
  },
  {
    name: "withIntegrity answers an append as the store does, `{ ok, head }`, with `owed` when the store says so, or the store's error, and never with the events as sealed",
    rules: ["integrity.door.answer"],
    run: async (scheme) => {
      const inner = memoryStore();
      const owing: LogStore = {
        ...inner,
        append: async (req, signal) => {
          const result = await inner.append(req, signal);
          return result.ok && req.events.length > 1
            ? { ...result, owed: true }
            : result;
        },
      };
      const store = withIntegrity(owing, { scheme });
      const runId = fresh("run");
      const [one, two] = [batch(runId, LEASE, 1), batch(runId, LEASE, 2)];
      equal(await append(store, runId, 0, one), { ok: true, head: 1 }, "1st");
      const owed = { ok: true, head: 3, owed: true };
      equal(await append(store, runId, 1, two), owed, "the store's owed");
      const conflict = { ok: false, error: "SequenceConflict" };
      const late = batch(runId, LEASE, 1);
      equal(await append(store, runId, 1, late), conflict, "the store's error");
    },
  },
  {
    name: "withIntegrity seals events that carry no `seq` before it appends them, and `seq` is the store's: the store numbers the sealed events, and they verify under any `seq`, which no scheme covers",
    rules: ["integrity.covers.seq", "integrity.covers.content"],
    run: async (scheme) => {
      const inner = memoryStore();
      const steps: string[] = [];
      const seal: IntegrityScheme["seal"] = (head, events, signal) => {
        steps.push(events.some((e) => "seq" in e) ? "seal of a seq" : "seal");
        return scheme.seal(head, events, signal);
      };
      const watched: LogStore = {
        ...inner,
        append: (req, signal) => {
          steps.push("append");
          return inner.append(req, signal);
        },
      };
      const store = withIntegrity(watched, { scheme: { ...scheme, seal } });
      const runId = fresh("run");
      await append(store, runId, 0, batch(runId, LEASE, 2));
      equal(steps, ["seal", "append"], "steps");
      const events = await inner.read({ runId }, live());
      equal(
        events.map((e) => e.seq),
        [1, 2],
        "seqs",
      );
      const moved = events.map((e) => Object.assign({}, e, { seq: e.seq + 7 }));
      equal((await scheme.verify(undefined, moved)).ok, true, "any seq");
    },
  },
  {
    name: "withIntegrity seals a retry of the same bare events again after the same head, and the store answers it { ok, head } and keeps the first, however the seal is randomized",
    rules: ["integrity.door.retry.sealed", "integrity.door.retry.answer"],
    run: async (scheme) => {
      const inner = memoryStore();
      const heads: (string | undefined)[] = [];
      const random = randomized(scheme);
      const seal: IntegrityScheme["seal"] = (head, events, signal) => {
        heads.push(head?.id);
        return random.seal(head, events, signal);
      };
      const store = withIntegrity(inner, { scheme: { ...random, seal } });
      const runId = fresh("run");
      const [a, b] = [batch(runId, LEASE, 2), batch(runId, LEASE, 1)];
      await append(store, runId, 0, a);
      await append(store, runId, 2, b);
      const kept = await stored(inner, runId);
      equal(await append(store, runId, 0, a), { ok: true, head: 3 }, "1st");
      equal(await append(store, runId, 2, b), { ok: true, head: 3 }, "2nd");
      equal(await stored(inner, runId), kept, "stored");
      const after = [undefined, a[1]?.id];
      equal(
        heads,
        [...after, ...after],
        "the head each attempt is sealed after",
      );
    },
  },
  {
    name: "withIntegrity refuses as ChainBroken, writing nothing, a batch in which an event carries prev or proof, sealed for this run or another",
    rules: ["integrity.door.sealed"],
    run: async (scheme) => {
      const store = withIntegrity(memoryStore(), { scheme });
      const runId = fresh("run");
      await append(store, runId, 0, batch(runId, LEASE, 2));
      const [head] = await store.read({ runId, fromSeq: 2 }, live());
      const [copy] = await scheme.seal(head, batch(runId, LEASE, 1));
      const mixed = [copy, ...batch(runId, LEASE, 1)] as NewEvent[];
      const { prev: _prev, ...unlinked } = copy as NewEvent;
      const proofOnly = scheme.key === undefined ? [] : [[unlinked]];
      const refused = await Promise.all(
        [[copy] as NewEvent[], mixed, ...proofOnly].map((events) =>
          append(store, runId, 2, events),
        ),
      );
      const broken = { ok: false, error: "ChainBroken" };
      equal(
        refused,
        refused.map(() => broken),
        "appends",
      );
      equal(await store.head({ runId }, live()), 2, "head");
    },
  },
  {
    name: "withIntegrity answers ChainBroken before LeaseLost, SequenceConflict and DuplicateEvent: a sealed batch under a lower lease, at a stale expectedSeq, of an event id already in the log",
    rules: ["log.append.answers.chain-first"],
    run: async (scheme) => {
      const inner = memoryStore();
      const store = withIntegrity(inner, { scheme });
      const runId = fresh("run");
      await append(store, runId, 0, batch(runId, LEASE, 2));
      const [kept] = await stored(inner, runId);
      const events = [kept as NewEvent];
      const stale = { runId, expectedSeq: 1, lease: LEASE - 1, events };
      equal(
        await inner.append(
          { ...stale, events: batch(runId, LEASE, 1) },
          live(),
        ),
        { ok: false, error: "LeaseLost" },
        "the store's answer to the same append, bare",
      );
      equal(
        await store.append(stale, live()),
        { ok: false, error: "ChainBroken" },
        "append",
      );
    },
  },
  {
    name: "withIntegrity passes a malformed append to the store unsealed, and the store rejects it",
    rules: ["integrity.door.passes.malformed"],
    run: async (scheme) => {
      const { scheme: watched, seals } = counted(scheme);
      const store = withIntegrity(memoryStore(), { scheme: watched });
      const runId = fresh("run");
      const other = batch(fresh("run"), LEASE, 1);
      await rejects(append(store, runId, 0, other), "another run's event");
      const bare = { runId, lease: LEASE, events: batch(runId, LEASE, 1) };
      await rejects(store.append(bare, live()), "no expectedSeq");
      equal(seals(), 0, "seals");
    },
  },
  {
    name: "withIntegrity, when the event at `expectedSeq` is not there as it reads the log, never hands the store the append's events: it sends a fencing append with the request's lease, and answers LeaseLost when the store does and SequenceConflict otherwise",
    rules: ["integrity.door.behind", "integrity.door.behind.answer"],
    run: async (scheme) => {
      const inner = memoryStore();
      const runId = fresh("run");
      const first = await scheme.seal(undefined, batch(runId, LEASE, 2));
      await append(inner, runId, 0, first.slice(0, 1));
      // Another writer lands the head between the door's read and its
      // append.
      const racing: LogStore = {
        ...inner,
        read: async (req, signal) => {
          const read = await inner.read(req, signal);
          await append(inner, runId, 1, first.slice(1));
          return read;
        },
      };
      const store = withIntegrity(racing, { scheme });
      const bare = batch(runId, LEASE, 1);
      equal(
        await append(store, runId, 2, bare),
        { ok: false, error: "SequenceConflict" },
        "append",
      );
      equal(
        (await inner.read({ runId }, live())).map((e) => e.id),
        first.map((e) => e.id),
        "stored",
      );
      const stale = { runId, expectedSeq: 5, lease: 1, events: bare };
      equal(
        await store.append(stale, live()),
        { ok: false, error: "LeaseLost" },
        "stale",
      );
    },
  },
];
