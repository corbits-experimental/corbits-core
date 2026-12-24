// The integrity scheme can be replaced like an adapter: nothing in the
// protocol, the executor or the node knows how a log is chained. This one
// is a keyed HMAC-SHA-256 chain, so only someone who holds the secret can
// extend it or check it. It plugs in where the default sha256 scheme does,
// at the node's door, which links every event: the secret stays with the
// node, and no worker or executor holds it.
// A reader that knows only the default refuses its logs instead of
// misreading them. It is checked with `runCases`, like the adapter of
// 08-swapping-adapters/02-write-an-adapter.

import { createIntegritySha256 } from "@corbits-experimental/core-adapter-integrity-sha256";
import { canonicalJson } from "@corbits-experimental/core-adapter-kit";
import { agent } from "@corbits-experimental/core";
import { testRuntime } from "@corbits-experimental/core/testing";
import {
  chainContent,
  verifyLog,
  type IntegrityReport,
  type IntegrityScheme,
  type NewEvent,
} from "@corbits-experimental/core-protocol";
import {
  integrityCases,
  runCases,
} from "@corbits-experimental/core-protocol/conformance";

function hmacChain(secret: string): IntegrityScheme {
  const schemeId = "hmac";
  const key = crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  // The `prev` that the event after this one must hold.
  const linkAfter = async (event: NewEvent): Promise<string> => {
    const bytes = new TextEncoder().encode(canonicalJson(chainContent(event)));
    const mac = await crypto.subtle.sign("HMAC", await key, bytes);
    return `${schemeId}-${new Uint8Array(mac).toHex()}`;
  };
  // A log with no head starts from a fixed link.
  const firstLink = (head: NewEvent | undefined): Promise<string> =>
    head === undefined ? Promise.resolve(`${schemeId}-start`) : linkAfter(head);
  return {
    id: schemeId,
    seal: async (head, events) => {
      const sealed: NewEvent[] = [];
      await events.reduce(async (prev, { proof: _proof, ...event }) => {
        const linked = { ...event, prev: await prev } as NewEvent;
        sealed.push(linked);
        return linkAfter(linked);
      }, firstLink(head));
      return sealed;
    },
    verify: async (head, events): Promise<IntegrityReport> => {
      const expectedPrevs = [
        await firstLink(head),
        ...(await Promise.all(events.map((event) => linkAfter(event)))),
      ];
      const firstBroken = events.findIndex(
        (event, index) =>
          event.prev !== expectedPrevs[index] || event.proof !== undefined,
      );
      if (firstBroken >= 0) {
        const reason = "it does not follow its head";
        return { ok: false, index: firstBroken, reason };
      }
      return { ok: true, signers: events.map((event) => event.proof?.key) };
    },
  };
}

const integrity = hmacChain("correct horse battery staple");
const greeter = agent({ name: "greeter", instructions: "Be brief." });
await using app = testRuntime({ replies: ["Hello!"], integrity });
const run = await app.start(greeter, "Hi.");
await run.output();
const events = await run.log({ stored: true });

console.log(events[1]?.prev?.slice(0, 5)); // "hmac-"
console.log((await verifyLog(events, { schemes: [integrity] })).ok); // true
const sha256Only = { schemes: [createIntegritySha256()] };
const sha256Check = await verifyLog(events, sha256Only);
console.log(sha256Check.ok || sha256Check.reason); // "seq 1: the log is chained with \"hmac\", not a scheme this reader knows (sha256)"
const wrongSecret = { schemes: [hmacChain("another secret")] };
const wrongSecretCheck = await verifyLog(events, wrongSecret);
console.log(wrongSecretCheck.ok || wrongSecretCheck.reason); // "seq 2: it does not follow its head"

// Every scheme answers the same suite of cases as the default.
const report = await runCases(integrityCases, async () => ({
  port: integrity,
}));
console.log(
  report.every((testCase) => testCase.ok),
  report.length,
); // "true 18"
