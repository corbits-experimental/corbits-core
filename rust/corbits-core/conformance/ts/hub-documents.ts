// Workflows that are data, on the Rust worker, over HTTP: the worker starts
// with none, and is told of each revision as it is saved, while the hub holds
// its claim. A run started right after completes; one that waits for a person
// as its workflow is replaced ends under the revision it began with. Once that
// is forgotten the run goes on under the new one, and is parked by one that
// has not a step it did. Prints one JSON line and exits non-zero on any disagreement.
//
//   bun ts/hub-documents.ts

import assert from "node:assert/strict";

import { judged, withWorker, type AtWork } from "./hub.ts";

const input = { email: "ada@example.com" };

// Each revision greets in its own way, once a colleague answered.
const revision = (greet: object, find = "find"): string =>
  JSON.stringify({
    id: "users/welcome",
    steps: {
      [find]: { tool: "find_customer" },
      ask: { tool: "ask_colleague", after: [find] },
      pause: { wait: { forMs: 50 }, after: ["ask"] },
      greet: {
        ...greet,
        after: ["pause"],
        input: { from: "steps.ask.output" },
      },
    },
    output: { from: "steps.greet.output" },
  });
const first = revision({ compute: "shout" });
// A child run, of an agent the worker holds by this workflow alone.
const second = revision({ run: "greeter" });
// The first step by another name: gone, for a run that did it.
const third = revision({ run: "greeter" }, "look");

const soon = () => ({ signal: AbortSignal.timeout(10_000) });

type Client = AtWork["client"];

async function save(tell: AtWork["tell"], text: string): Promise<string> {
  const answer = (await tell(text)) as { saved?: string; hash?: string };
  assert.equal(answer.saved, "users/welcome", JSON.stringify(answer));
  return answer.hash ?? "";
}

// Starts a run, and waits until the colleague is asked.
async function asked(client: Client) {
  const run = await client.run({ ref: "users/welcome" }, { input, ...soon() });
  assert.equal(run.waitingOn, "answer", JSON.stringify(run));
  const about = "customer ada@example.com";
  assert.deepEqual(run.gates[0]?.request, { about });
  return run;
}

type Asked = Awaited<ReturnType<typeof asked>>;

// Answers, and checks that the run ends with `output`, decided by the
// revisions of these hashes, one after the other.
async function ends(
  client: Client,
  run: Asked,
  output: string,
  ...decidedBy: string[]
) {
  await client.answer(run.gates[0], { content: "ada" });
  const report = await client.run(run.runId, soon());
  assert.equal(report.status, "completed", JSON.stringify(report));
  assert.equal(report.output, output);
  const events = await client.events(run.runId);
  const { status, problems } = judged(events);
  assert.deepEqual([status, problems], ["completed", []]);
  const hashes = events
    .filter((event) => event.kind === "director.resolved")
    .map((event) => event.data.directorHash);
  assert.deepEqual(hashes, decidedBy);
}

// A run that did a step now gone is parked, and not guessed at.
async function parks(client: Client, run: Asked, from: string, to: string) {
  await client.answer(run.gates[0], { content: "ada" });
  const { gates } = await client.run(run.runId, soon());
  assert.equal(gates[0]?.gateId, "workflow-changed-1");
  const request = gates[0].request as { problem: object };
  assert.deepEqual(request.problem, {
    why: "version",
    stepsNoLongerThere: ["find"],
    stepsOfAnotherKind: [],
  });
  assert.deepEqual(gates[0].parked, { directorHash: to, wentOnHash: from });
}

await withWorker(
  "document-worker",
  { serves: ["users/welcome", "greeter"], spawns: ["greeter"] },
  async ({ client, tell, stop }) => {
    // The hub holds a claim of no director by the time the first is saved.
    await Bun.sleep(500);
    const refused = (await tell('{ "id": "users/welcome" }')) as object;
    assert.ok("refused" in refused, JSON.stringify(refused));
    const one = await save(tell, first);
    const began = performance.now();
    const before = await asked(client);
    // Were the claim that is held not given up, this took up to 20 seconds.
    const tookMs = Math.round(performance.now() - began);
    assert.ok(tookMs < 5000, `taken after ${tookMs} ms`);
    const alike = await asked(client);

    const two = await save(tell, second);
    assert.notEqual(one, two);
    const after = await asked(client);
    await ends(client, after, "Hello, ada!", two);
    await ends(client, before, "ADA", one);

    const forgot = await tell(`forget users/welcome ${one}`);
    assert.deepEqual(forgot, { forgot: true });
    await ends(client, alike, "Hello, ada!", one, two);

    const last = await asked(client);
    const three = await save(tell, third);
    const forgotToo = await tell(`forget users/welcome ${two}`);
    assert.deepEqual(forgotToo, { forgot: true });
    await parks(client, last, two, three);

    assert.equal(await stop(), 0);
    console.log(JSON.stringify({ ok: true, one, two, three, tookMs }));
  },
);
