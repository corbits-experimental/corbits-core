// The tagline workflow end to end through a runtime of one process on each
// persistent store family (log store, lease and inbox from the same family),
// and a runtime stopped mid tool call whose runs a second runtime finishes
// from what the stores kept, on memory as on the persistent families.

import { afterEach, expect, test } from "bun:test";
import { runtime } from "@corbits-experimental/core";
import { scripted } from "@corbits-experimental/core/testing";
import { postgresFamily, sqlite } from "./sql-families.ts";
import { jsonl, memory, type Backing, type Family } from "./store-families.ts";
import { childOf, hangingWordCount, runTree, withBlobs } from "./support.ts";
import {
  PUBLISHED,
  SCRIPT,
  taglineWorkflow,
  TRIGGER,
} from "./tagline-workflow.ts";

const PG_TEST_URL = process.env["PG_TEST_URL"];
const families = [
  jsonl,
  sqlite,
  ...(PG_TEST_URL === undefined ? [] : [postgresFamily(PG_TEST_URL)]),
];

const backings: Backing[] = [];
async function open(family: Family): Promise<Backing> {
  const backing = await family.open();
  backings.push(backing);
  return backing;
}
afterEach(async () => {
  await Promise.all(backings.splice(0).map((b) => b.dispose()));
});

for (const family of families) {
  test(`${family.name}: the workflow converges and publishes`, async () => {
    const backing = await open(family);
    const published: string[] = [];
    await using app = runtime({
      stores: withBlobs(backing.connect()),
      inference: scripted(SCRIPT),
    });
    const { runId, state } = await app.operator.run(
      taglineWorkflow({ published }),
      { trigger: TRIGGER },
    );
    expect(state.status.status).toBe("completed");
    expect(state.steps["publish"]?.phase).toBe("completed");
    const tree = await runTree(app.operator, runId);
    expect(tree).toHaveLength(5);
    expect(tree.every((s) => s.status.status === "completed")).toBe(true);
    expect(published).toEqual([PUBLISHED]);
  });
}

for (const family of [memory, jsonl, sqlite]) {
  test(`${family.name}: a runtime stopped mid tool call is finished by the next`, async () => {
    const backing = await open(family);
    const stuck = hangingWordCount();
    const published: string[] = [];
    const killed = runtime({
      stores: withBlobs(backing.connect()),
      inference: scripted(SCRIPT.slice(0, 1)),
    });
    const first = killed.operator;
    const runId = await first.start(
      taglineWorkflow({ published, measure: stuck.tool }),
      { trigger: TRIGGER },
    );
    const driving = first.run(runId);
    await stuck.called;
    await killed[Symbol.asyncDispose]();
    await driving;
    const agent = await childOf(first, await childOf(first, runId));
    expect((await first.state(runId)).status.status).toBe("running");
    expect((await first.state(agent)).inFlight.map((i) => i.kind)).toEqual([
      "intent.tools.run",
    ]);

    const next = runtime({
      stores: withBlobs(backing.connect()),
      uses: [taglineWorkflow({ published })],
      inference: scripted(SCRIPT.slice(1)),
    });
    const second = next.operator;
    const { state } = await second.run(runId);
    await next[Symbol.asyncDispose]();
    expect(state.status.status).toBe("completed");
    expect(state.steps["publish"]?.phase).toBe("completed");
    expect(published).toEqual([PUBLISHED]);
    const interrupted = (await second.events(agent)).find(
      (e) => e.kind === "outcome.tools.run",
    );
    expect(interrupted?.data).toMatchObject({
      result: { ok: false, error: { code: "interrupted" } },
    });
    expect(
      (await runTree(second, runId)).every(
        (s) => s.status.status === "completed",
      ),
    ).toBe(true);
  });
}
