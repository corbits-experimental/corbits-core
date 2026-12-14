import type { Event } from "../../internal/events/schema.ts";
import type { RunId } from "../../internal/ids.ts";
import type { IntegrityScheme } from "../../internal/integrity/scheme.ts";
import { verifyLog } from "../../internal/integrity/verify.ts";
import { check, equal } from "./assert.ts";
import { batch } from "./log-store-events.ts";
import { fresh, live, type Case } from "./support.ts";

// What every integrity scheme must do,
// whether or not it signs.

// The lease every event names.
const LEASE = 2;

// Five events sealed as two appends, as a writer seals them: each batch
// after the last event of the one before.
async function sealedRun(
  scheme: IntegrityScheme,
  runId: RunId = fresh("run"),
): Promise<Event[]> {
  const [a, b] = [batch(runId, LEASE, 2), batch(runId, LEASE, 3)];
  const first = await scheme.seal(undefined, a, live());
  const second = await scheme.seal(first.at(-1), b, live());
  return [...first, ...second].map(
    (event, i) => Object.assign({ v: 1, seq: i + 1 }, event) as Event,
  );
}

const renumbered = (events: readonly Event[]): Event[] =>
  events.map(({ seq: _seq, ...event }, i) =>
    Object.assign(event, { seq: i + 1 }),
  ) as Event[];

async function brokenAt(
  scheme: IntegrityScheme,
  events: readonly Event[],
): Promise<number> {
  const report = await scheme.verify(undefined, events, live());
  check(!report.ok, "verify accepted a log that was tampered with");
  return report.index;
}

export const integrityCases: readonly Case<IntegrityScheme>[] = [
  {
    name: "seal gives each event its prev, the scheme's link to the event before it tagged `<id>-`, after a head or none, and verify says that events continue from a head, or from none, with the key whose proof holds on each",
    rules: [
      "integrity.scheme.seal-prev",
      "integrity.scheme.verify",
      "integrity.tag.prev",
    ],
    run: async (scheme) => {
      const events = await sealedRun(scheme);
      for (const event of events) {
        check(
          event.prev?.startsWith(`${scheme.id}-`) === true,
          `prev ${String(event.prev)} is not tagged ${scheme.id}`,
        );
      }
      const report = await scheme.verify(undefined, events, live());
      equal(
        report,
        { ok: true, signers: events.map(() => scheme.key) },
        "report",
      );
      const tail = await scheme.verify(events[1], events.slice(2), live());
      check(tail.ok, "verify refused a batch after its head");
    },
  },
  {
    name: "seal under a signing scheme gives every event a proof whose `key` is the scheme's own, tagged with its algorithm (`ed25519-<base64>`), and a stripped proof leaves the event unsigned",
    rules: [
      "integrity.scheme.seal-proof",
      "integrity.scheme.per-event",
      "integrity.tag.key",
    ],
    run: async (scheme) => {
      const events = await sealedRun(scheme);
      if (scheme.key === undefined) {
        check(
          events.every((e) => e.proof === undefined),
          "a proof unasked",
        );
        return;
      }
      check(
        events.every((e) => e.proof?.key === scheme.key),
        "proof key",
      );
      check(/^[a-z0-9]+-[\w+/=-]+$/u.test(scheme.key), "the key's tag");
      const { proof: _proof, ...stripped } = events[2] as Event;
      const report = await scheme.verify(
        undefined,
        events.with(2, stripped as Event),
        live(),
      );
      check(report.ok && report.signers[2] === undefined, "stripped proof");
    },
  },
  {
    name: "verify finds an edited, a reformatted, a removed and a reordered event",
    rules: ["integrity.covers.format", "integrity.covers.order"],
    run: async (scheme) => {
      const events = await sealedRun(scheme);
      const edited = events.with(2, {
        ...(events[2] as Event),
        data: { message: "changed" },
      } as Event);
      // The edit shows at the event itself when it carries a proof, and at
      // the next event's link either way.
      check([2, 3].includes(await brokenAt(scheme, edited)), "edit");
      // The format is covered: no one changes what a reader takes it for.
      const reformatted = events.with(2, {
        ...(events[2] as Event),
        v: 2,
      } as unknown as Event);
      check([2, 3].includes(await brokenAt(scheme, reformatted)), "format");
      const removed = renumbered(events.toSpliced(2, 1));
      equal(await brokenAt(scheme, removed), 2, "removal");
      const [c, d] = [events[2] as Event, events[3] as Event];
      const reordered = renumbered(events.with(2, d).with(3, c));
      equal(await brokenAt(scheme, reordered), 2, "reorder");
    },
  },
  {
    name: "a chain covers the run id: a prefix replayed under another run id does not verify",
    rules: ["integrity.covers.run-id"],
    run: async (scheme) => {
      const events = await sealedRun(scheme);
      const copy = events
        .slice(0, 3)
        .map(({ runId: _runId, ...e }) => Object.assign(e, { runId: "fork" }));
      const report = await scheme.verify(undefined, copy, live());
      check(!report.ok, "a prefix replayed under another run id verified");
    },
  },
  {
    name: "an edit of the last event is refused at that event by its proof, which signs all of its event but `seq` and `proof`, and with no proofs shows nowhere, the link that covers an event being in the event after it",
    rules: ["integrity.covers.proof", "integrity.limits.last-edit"],
    run: async (scheme) => {
      const events = await sealedRun(scheme);
      const last = events.at(-1) as Event;
      const moved = events.with(4, { ...last, seq: 99 });
      check((await scheme.verify(undefined, moved, live())).ok, "seq");
      const data = { message: "changed" };
      const edited = events.with(4, { ...last, data } as Event);
      const report = await scheme.verify(undefined, edited, live());
      if (scheme.key === undefined) {
        check(report.ok, "an edit of the last event showed with no proof");
        return;
      }
      check(!report.ok && report.index === 4, "an edited last event");
      const inside = events.with(2, { ...(events[2] as Event), data } as Event);
      equal(await brokenAt(scheme, inside), 2, "an edited event");
    },
  },
  {
    name: "verifyLog checks a whole log from seq 1 by the scheme its first prev names among those given, and refuses, naming its first bad seq in a `reason` that begins `seq <n>:`, a log that is not chained, is out of order, or is chained under a scheme or written in a format the reader does not know",
    rules: [
      "integrity.verify.scheme",
      "integrity.verify.refused",
      "integrity.tag.reader",
    ],
    run: async (scheme) => {
      const events = await sealedRun(scheme);
      const signers = events.map(() => scheme.key);
      equal(
        await verifyLog(events, { schemes: [scheme] }),
        { ok: true, scheme: scheme.id, signers },
        "verdict",
      );
      const unknown = await verifyLog(events, { schemes: [] });
      check(!unknown.ok && unknown.seq === 1, "an unknown scheme verified");
      check(unknown.reason.startsWith("seq 1: "), unknown.reason);
      const foreign = events.with(0, {
        ...(events[0] as Event),
        prev: `x${scheme.id}-0`,
      } as Event);
      const other = await verifyLog(foreign, { schemes: [scheme] });
      check(!other.ok && other.seq === 1, "a foreign link verified");
      const newer = events.with(1, { ...events[1], v: 2 } as unknown as Event);
      equal(
        await verifyLog(newer, { schemes: [scheme] }),
        {
          ok: false,
          seq: 2,
          reason: "seq 2: format 2, and this reader reads up to 1",
        },
        "a format this reader does not know",
      );
      const bare = events.map(({ prev: _prev, ...event }) => event as Event);
      const unchained = await verifyLog(bare, { schemes: [scheme] });
      check(!unchained.ok && unchained.seq === 1, "an unchained log verified");
      check(unchained.reason.startsWith("seq 1: "), unchained.reason);
      const [one, two] = [events[1] as Event, events[2] as Event];
      equal(
        await verifyLog(events.with(1, two).with(2, one), {
          schemes: [scheme],
        }),
        { ok: false, seq: 2, reason: "seq 2: it is out of place" },
        "a log out of order",
      );
    },
  },
  {
    name: "verifyLog given trusted keys refuses an event no trusted key signed",
    rules: ["integrity.verify.trusted", "integrity.key.reader"],
    run: async (scheme) => {
      const events = await sealedRun(scheme);
      const untrusted = await verifyLog(events, {
        schemes: [scheme],
        trusted: ["ed25519-AAAA"],
      });
      check(!untrusted.ok && untrusted.seq === 1, "untrusted verified");
      if (scheme.key === undefined) return;
      const trusted = [scheme.key];
      const verdict = await verifyLog(events, { schemes: [scheme], trusted });
      check(verdict.ok, "a log signed by a trusted key was refused");
    },
  },
];
