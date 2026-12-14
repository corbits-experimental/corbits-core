// The party convention, checked through what its companion
// exports: a reader's checks directly, the door as a hub's `authenticate`.

import { afterAll, expect, test } from "bun:test";
import * as nodeCrypto from "node:crypto";
import { createCryptoWebcrypto } from "@corbits-experimental/core-adapter-crypto-webcrypto";
import { createInboxMemory } from "@corbits-experimental/core-adapter-inbox-memory";
import { createInferenceScripted } from "@corbits-experimental/core-adapter-inference-scripted";
import { proofHolds } from "@corbits-experimental/core-adapter-integrity-sha256";
import { canonicalJson } from "@corbits-experimental/core-adapter-kit";
import { createLeaseMemory } from "@corbits-experimental/core-adapter-lease-memory";
import { createLogStoreMemory } from "@corbits-experimental/core-adapter-log-store-memory";
import { createHubClient } from "@corbits-experimental/core-client";
import type { HubError } from "@corbits-experimental/core-client";
import { createHub } from "@corbits-experimental/core-hub";
import { createBlobsMemory } from "@corbits-experimental/core-protocol";
import type { Sigs } from "@corbits-experimental/core-protocol";
import { defineAgent } from "@corbits-experimental/core";
import { createWorker } from "@corbits-experimental/core-worker";
import * as parties from "./01-a-party-request.party.ts";

const { answer, answerProblem, idOf, request, requestProblem } = parties;
const webcrypto = createCryptoWebcrypto();
const verifiers = parties.verifiersFor(webcrypto);
const sha256 = (text: string) =>
  nodeCrypto.createHash("sha256").update(text).digest("hex");
const NONE = { key: "", sig: "" };
// Whether the first of `sigs` signs `prefix`, `:` and the JCS of `statement`.
const signs = ([proof = NONE]: Sigs, prefix: string, statement: unknown) => {
  const text = `${prefix}:${canonicalJson(statement)}`;
  return proofHolds(webcrypto, proof, new TextEncoder().encode(text));
};
const hybrid = async () => {
  const pair = await webcrypto.generateSigningKeyPair();
  return parties.party([parties.ed25519(webcrypto, pair), parties.mldsa65()]);
};
const acme = await hybrid();
const [edKey = "", mldsaKey = ""] = acme.signers.map((signer) => signer.key);
const GLOBEX = idOf(["ed25519-globex"]);
const now = new Date().toISOString();
const soon = new Date(Date.now() + 60_000).toISOString();
const job = { to: GLOBEX, directorRef: "quoter", input: "Quote 400 bolts." };
const ask = (from = acme, more: { hash?: string; until?: string } = {}) =>
  request(from, { ...job, until: soon, ...more });
type Signed = Awaited<ReturnType<typeof request>>;
// A request as the `run.started` of its run carries it.
const startOf = ({ principal, hash, labels, sigs }: Signed) => {
  const directorHash = hash;
  return { principal, directorRef: "quoter", directorHash, labels, sigs };
};
const problemOf = (start: Parameters<typeof requestProblem>[1], me = GLOBEX) =>
  requestProblem(verifiers, start, me, now);
const until = async (time: string) =>
  problemOf(startOf(await ask(acme, { until: time })));
const signed = await ask(acme, { hash: "sha256-quoter" });
const asked = startOf(signed);
const [edSig, mldsaSig] = signed.sigs as [Sigs[0], Sigs[0]];
const forged = ([first = NONE, ...rest]: Sigs) => {
  const sig = `${first.sig.startsWith("A") ? "B" : "A"}${first.sig.slice(1)}`;
  return [{ ...first, sig }, ...rest];
};
const rawKey = (tag: string) =>
  Buffer.from(tag.slice(tag.indexOf("-") + 1), "base64");
const NOT_ITS_KEYS = "principal is not the party whose keys signed";
const ED_FAILS = "its ed25519 signature does not hold";
const STRANGER = "it is from a party this node does not deal with";

test("A party's id is `party-sha256-` and the 64 lowercase hex of the SHA-256 of `JCS({ keys })`, `keys` its tagged public keys sorted [party.id]", () => {
  const keys = [edKey, mldsaKey].toSorted();
  expect(acme.id).toBe(`party-sha256-${sha256(canonicalJson({ keys }))}`);
  expect(acme.id).toMatch(/^party-sha256-[0-9a-f]{64}$/u);
  expect(idOf(keys.toReversed())).toBe(acme.id);
});

test("A key's tag is its algorithm, `-` and the standard padded base64 of the raw public key: `ed25519` of an Ed25519 key's 32 bytes, `mldsa65` of an ML-DSA-65 key's 1952 [party.key.tag]", () => {
  expect(edKey).toMatch(/^ed25519-[A-Za-z0-9+/]{43}=$/u);
  expect(rawKey(edKey)).toHaveLength(32);
  expect(mldsaKey).toMatch(/^mldsa65-[A-Za-z0-9+/]+={0,2}$/u);
  expect(rawKey(mldsaKey)).toHaveLength(1952);
});

test("A card of two keys is one party id, the id of neither key alone, and a card of new keys is another party id [party.card][party.new-keys]", async () => {
  const ids = [acme.id, idOf([edKey]), idOf([mldsaKey]), (await hybrid()).id];
  expect(new Set(ids).size).toBe(4);
  expect(signed.principal).toBe(acme.id);
  expect(signed.sigs.map((proof) => proof.key)).toEqual([edKey, mldsaKey]);
});

test("A request is signed over the UTF-8 bytes of `intx-party-request-1:` and `JCS({ principal, directorRef, directorHash?, labels })`, `directorHash` present only when the party pins the director's version, and its id is `req-` and the first 40 hex of the SHA-256 of those bytes [party.request.statement][party.request.id]", async () => {
  const { principal, labels } = signed;
  const directorHash = "sha256-quoter";
  const stated = { principal, directorRef: "quoter", directorHash, labels };
  expect(await signs(signed.sigs, "intx-party-request-1", stated)).toBe(true);
  const hash = sha256(`intx-party-request-1:${canonicalJson(stated)}`);
  expect(signed.runId).toBe(`req-${hash.slice(0, 40)}`);
  const free = await ask();
  const unpinned = { principal, directorRef: "quoter", labels: free.labels };
  expect(await signs(free.sigs, "intx-party-request-1", unpinned)).toBe(true);
});

test("A request's trigger payload is `{ salt, input }`, `salt` 16 random bytes in base64, and its `id.input` is `sha256-` and the hex SHA-256 of the payload's JCS [party.salt]", async () => {
  const { salt, ...rest } = signed.input as { salt: string; input: unknown };
  expect(rest).toEqual({ input: job.input });
  expect(salt).toMatch(/^[A-Za-z0-9+/]{22}==$/u);
  expect(((await ask()).input as { salt: string }).salt).not.toBe(salt);
  const hashed = `sha256-${sha256(canonicalJson(signed.input))}`;
  expect(signed.labels?.[parties.INPUT]).toBe(hashed);
});

test("On a start with `sigs` every `id.` label is signed and no other is: a reader's check holds with another label added, and fails with an `id.` label added or changed [party.labels.signed][party.request.statement]", async () => {
  const labelled = (more: Record<string, string>) =>
    problemOf({ ...asked, labels: { ...asked.labels, ...more } });
  expect(await problemOf(asked)).toBeUndefined();
  expect(await labelled({ team: "sales" })).toBeUndefined();
  const later = new Date(Date.now() + 120_000).toISOString();
  expect(await labelled({ [parties.UNTIL]: later })).toBe(ED_FAILS);
  expect(await labelled({ "id.more": "x" })).toBe(ED_FAILS);
});

test("A request stripped of one of its card's signatures fails a reader's check, `principal is not the party whose keys signed` [party.card.all-sign]", async () => {
  expect(await problemOf({ ...asked, sigs: [edSig] })).toBe(NOT_ITS_KEYS);
  expect(await problemOf({ ...asked, sigs: [mldsaSig] })).toBe(NOT_ITS_KEYS);
});

test("A reader fails a request any one of whose signatures does not hold, naming the algorithm: `its mldsa65 signature does not hold` [party.reader.signatures][party.card.all-sign]", async () => {
  const [mldsaForged = NONE] = forged([mldsaSig]);
  const why = "its mldsa65 signature does not hold";
  expect(await problemOf({ ...asked, sigs: [edSig, mldsaForged] })).toBe(why);
  expect(await problemOf({ ...asked, sigs: forged(signed.sigs) })).toBe(
    ED_FAILS,
  );
});

test("A reader fails a request signed under an algorithm it does not know, naming it: `slhdsa is an algorithm this reader does not know` [party.reader.algorithm]", async () => {
  const sigs: Sigs = [edSig, { key: "slhdsa-AAAA", sig: "AAAA" }];
  const principal = idOf(sigs.map(({ key }) => key));
  const why = "slhdsa is an algorithm this reader does not know";
  expect(await problemOf({ ...asked, principal, sigs })).toBe(why);
});

test("A reader fails a request whose `principal` is not the party id of the keys that signed it [party.reader.principal]", async () => {
  const principal = (await hybrid()).id;
  expect(await problemOf({ ...asked, principal })).toBe(NOT_ITS_KEYS);
});

test("A reader fails a request whose `id.to` is not the reader's own party id, `it is for another party` [party.reader.to]", async () => {
  const why = "it is for another party";
  expect(await problemOf(asked, idOf(["ed25519-initech"]))).toBe(why);
});

test("A reader fails a request whose `id.until` does not parse as a time or is before the event's `at`, and passes one whose `id.until` is that `at` [party.reader.until]", async () => {
  expect(await until("tomorrow")).toBe("id.until is not a time");
  const past = new Date(Date.parse(now) - 1).toISOString();
  expect(await until(past)).toBe("it had expired");
  expect(await until(now)).toBeUndefined();
});

test("A start with a request's `id.` labels and no `sigs`, as a child's is, fails a reader's check: `it carries no signatures` [party.reader.child]", async () => {
  const { sigs: _, ...child } = asked;
  expect(await problemOf(child)).toBe("it carries no signatures");
});

const gate = "evt-gate-opened";
const approval = { decision: "approved", reason: "at 40 EUR" } as const;
const approved = await answer(acme, GLOBEX, gate, approval);
const answerOf = (given: typeof approved, opened = gate, me = GLOBEX) =>
  answerProblem(verifiers, given, opened, me);

test("An answer is signed over `intx-party-answer-1:` and `JCS({ principal, to, gate, decision, reason? })`: a reader's check fails it for another node or another `gate.opened` event [party.answer.statement]", async () => {
  const bare = { principal: acme.id, to: GLOBEX, gate, decision: "approved" };
  const statement = { ...bare, reason: approval.reason };
  expect(
    await signs(approved.sigs ?? [], "intx-party-answer-1", statement),
  ).toBe(true);
  const plain = await answer(acme, GLOBEX, gate, { decision: "approved" });
  expect(await signs(plain.sigs ?? [], "intx-party-answer-1", bare)).toBe(true);
  expect(await answerOf(approved)).toBeUndefined();
  expect(await answerOf(approved, "evt-other")).toBe(ED_FAILS);
  expect(await answerOf(approved, gate, acme.id)).toBe(ED_FAILS);
});

test("An answer's signatures hold whatever its `content`, and fail when its `decision` changes [party.answer.not-content]", async () => {
  expect(await answerOf({ ...approved, content: "anything" })).toBeUndefined();
  expect(await answerOf({ ...approved, decision: "denied" })).toBe(ED_FAILS);
});

// Globex: a hub whose door takes the parties in `customers`, and a worker.
const quoter = defineAgent({ id: "quoter", systemPrompt: "Quote." });
const customers = new Set([acme.id]);
const authenticate = parties.door(verifiers, GLOBEX, {
  gateEvent: async () => gate,
  hashOf: (ref: string) => (ref === quoter.ref ? quoter.hash : undefined),
  knows: (id: string) => customers.has(id),
});
const globex = () =>
  createHub({
    ports: {
      logStore: createLogStoreMemory(),
      lease: createLeaseMemory(),
      inbox: createInboxMemory(),
      blobs: createBlobsMemory(),
    },
    tokens: {
      operator: [{ id: "op", token: "op", erase: true }],
      executor: [{ id: "worker", token: "ex", serves: ["*"] }],
    },
    authenticate,
    spill: { over: 0 },
  });
const hub = globex();
const script = ["40 EUR.", "40 EUR.", "40 EUR.", "40 EUR."];
const worker = createWorker({
  ...hub.connect("ex"),
  directors: [quoter],
  ports: { inference: createInferenceScripted({ script }) },
});
afterAll(async () => {
  await worker[Symbol.asyncDispose]();
  await hub[Symbol.asyncDispose]();
});
const operator = createHubClient(hub.connect("op"));
const asAcme = createHubClient(hub.connect("acme"));
// What a start came to: "started", or the door's or the node's refusal.
const start = (
  asking: Signed,
  by: "message" | "code" = "message",
  at = asAcme,
) =>
  at.start("quoter", asking).then(
    () => "started",
    (error: HubError) => error.failure[by],
  );
const answered = async (from: parties.Party) => {
  const body = JSON.stringify(await answer(from, GLOBEX, gate, approval));
  const url = "http://globex/runs/req-1/gates/g1/answer";
  return authenticate({ request: new Request(url, { method: "POST", body }) });
};
const pinned = await ask(acme, { hash: quoter.hash });

test("The door admits a signed start as its party, whose id is the run's `principal`, and refuses a forged one saying why [party.door][party.principal]", async () => {
  expect(await start({ ...pinned, sigs: forged(pinned.sigs) })).toBe(ED_FAILS);
  expect(await asAcme.start("quoter", pinned)).toBe(pinned.runId);
  const ran = await operator.run(pinned.runId);
  expect(ran.state.status.principal).toBe(acme.id);
});

test("The director of a party request is handed `{ salt, input }` as its trigger's payload, and erasing the run removes the salt with the input [party.salt.director][party.salt.erased]", async () => {
  const ran = await operator.run(pinned.runId);
  expect(ran.state.status.trigger?.payload).toEqual(pinned.input);
  const { salt } = pinned.input as { salt: string };
  expect(JSON.stringify(await operator.events(pinned.runId))).toContain(salt);
  await operator.erase(pinned.runId);
  const kept = JSON.stringify(await operator.events(pinned.runId));
  expect(kept).not.toContain(salt);
  expect(kept).not.toContain(job.input);
  expect(kept).toContain(pinned.labels?.[parties.INPUT] ?? "");
});

test("A checking node refuses a signed start under a run id that is not its request's id [party.run-id]", async () => {
  const other = { ...(await ask()), runId: "req-another" };
  expect(await start(other)).toBe("its run id is not its request's");
});

test("A repeat of a request is refused `run-exists` while its run's log is kept and `run-deleted` after the run was deleted, the door and the application remembering nothing [party.repeat]", async () => {
  expect(await start(pinned, "code")).toBe("run-exists");
  await operator.delete(pinned.runId);
  expect(await start(pinned, "code")).toBe("run-deleted");
});

test("A node whose stores were replaced has forgotten a deleted run's id and starts its request again [party.limits.replay]", async () => {
  await using fresh = globex();
  const again = createHubClient(fresh.connect("acme"));
  expect(await start(pinned, "code", again)).toBe("started");
});

test("The door refuses a start whose `directorHash` is not the hash of the director the node would start for its `directorRef`, and starts one that names no `directorHash` [party.door.version][party.request.unpinned]", async () => {
  const why = "it names a version of quoter this node does not run";
  expect(await start(await ask(acme, { hash: "sha256-another" }))).toBe(why);
  expect(await start(await ask())).toBe("started");
});

test("The door refuses a start and an answer whose signatures hold from a party id its node's table does not hold, `it is from a party this node does not deal with`, and a forged one for its signature [party.door.unknown-party]", async () => {
  const stranger = await hybrid();
  const asking = await ask(stranger);
  expect(await start(asking)).toBe(STRANGER);
  expect(await start({ ...asking, sigs: forged(asking.sigs) })).toBe(ED_FAILS);
  expect(await answered(stranger)).toEqual({ refused: STRANGER });
  expect(await answered(acme)).toEqual({ id: acme.id });
});

test("A node's table is of party ids: a party is admitted under new keys once the node holds its new id, and under its old keys no longer once the node drops their row [party.table.node][party.rekey][party.door.retire]", async () => {
  const [old, renewed] = [await hybrid(), await hybrid()];
  customers.add(old.id);
  expect(await start(await ask(old))).toBe("started");
  expect(await start(await ask(renewed))).toBe(STRANGER);
  customers.add(renewed.id);
  customers.delete(old.id);
  expect(await start(await ask(renewed))).toBe("started");
  expect(await start(await ask(old))).toBe(STRANGER);
});
