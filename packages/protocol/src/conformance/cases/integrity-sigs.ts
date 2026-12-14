import type { Event, NewEvent } from "../../internal/events/schema.ts";
import type { IntegrityScheme } from "../../internal/integrity/scheme.ts";
import { integrityCases as chainCases } from "./integrity.ts";
import { doorCases } from "./integrity-door.ts";
import { verifyLog } from "../../internal/integrity/verify.ts";
import { check, equal } from "./assert.ts";
import { batch } from "./log-store-events.ts";
import { fresh, live, type Case } from "./support.ts";

// The chain covers a party's signatures as it covers any data, though no scheme reads them.
const sigsCovered: Case<IntegrityScheme> = {
  name: "the chain covers a start's sigs as data and no scheme and not verifyLog reads them: a log whose sigs no key made verifies, and a changed or dropped signature breaks it",
  rules: ["integrity.covers.sigs", "run.sigs.kernel.unread"],
  run: async (scheme) => {
    const sigs = [{ key: "ed25519-party", sig: "signed" }];
    const [first, ...rest] = batch(fresh("run"), 1, 2);
    const trigger = { type: "manual", payload: null };
    const data = { directorRef: "d", trigger, sigs };
    const start = { ...first, kind: "run.started", data } as NewEvent;
    const sealed = await scheme.seal(undefined, [start, ...rest], live());
    const events = sealed.map(
      (event, i) => Object.assign({ v: 1, seq: i + 1 }, event) as Event,
    );
    check((await scheme.verify(undefined, events, live())).ok, "as sealed");
    const whole = await verifyLog(events, { schemes: [scheme] });
    check(whole.ok, `verifyLog: ${JSON.stringify(whole)}`);
    const forged = { ...data, sigs: [{ key: "ed25519-party", sig: "x" }] };
    const { sigs: _dropped, ...unsigned } = data;
    const reports = await Promise.all(
      [forged, unsigned].map((changed) =>
        scheme.verify(
          undefined,
          events.with(0, { ...events[0], data: changed } as Event),
          live(),
        ),
      ),
    );
    check(
      reports.every((report) => !report.ok),
      "a changed sigs verified",
    );
  },
};

// Three events of a run as a store holds them, sealed in one append.
async function sealedLog(scheme: IntegrityScheme): Promise<Event[]> {
  const sealed = await scheme.seal(
    undefined,
    batch(fresh("run"), 1, 3),
    live(),
  );
  return sealed.map((e, i) => Object.assign({ v: 1, seq: i + 1 }, e) as Event);
}

// What `verifyLog` says of a log that is whole, cut short or filled.
const logCases: readonly Case<IntegrityScheme>[] = [
  {
    name: "verifyLog accepts a log with events dropped from its end, a shorter valid chain, signed or not, and answers as `signers[i]` the key whose proof holds on seq `i + 1`",
    rules: ["integrity.limits.truncation", "integrity.verify.signers"],
    run: async (scheme) => {
      const events = await sealedLog(scheme);
      const { proof: _proof, ...unsigned } = events[1] as Event;
      const verdict = await verifyLog([events[0] as Event, unsigned as Event], {
        schemes: [scheme],
      });
      const signers = [scheme.key, undefined];
      equal(verdict, { ok: true, scheme: scheme.id, signers }, "verdict");
    },
  },
  {
    name: "verifyLog refuses an event that holds a value its `blobs` names (`seq <n>: it holds a value its blobs name: verify a log as stored, then fill it`)",
    rules: ["integrity.verify.as-stored"],
    run: async (scheme) => {
      const events = await sealedLog(scheme);
      const blobs = [
        { path: "message", blob: `sha256-${"0".repeat(64)}`, size: 9 },
      ];
      const filled = events.with(1, { ...events[1], blobs } as Event);
      const reason =
        "seq 2: it holds a value its blobs name: verify a log as stored, then fill it";
      equal(
        await verifyLog(filled, { schemes: [scheme] }),
        { ok: false, seq: 2, reason },
        "a filled event",
      );
    },
  },
];

// What every integrity scheme must do,
// on its own and at a node's door.
export const integrityCases: readonly Case<IntegrityScheme>[] = [
  ...chainCases,
  sigsCovered,
  ...logCases,
  ...doorCases,
];
