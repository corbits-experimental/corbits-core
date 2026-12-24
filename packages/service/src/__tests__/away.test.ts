// Somebody is not there: a hub, a worker, or a worker with the version its caller has.
import { expect, test } from "bun:test";
import { defineModule, type, workflow } from "@corbits-experimental/core";
import { connect, worker } from "../index.ts";
import { code, hubFor, quick } from "./pieces.ts";

const post = defineModule({
  name: "post",
  inputs: { came: type({ id: "string" }) },
});
const other = defineModule({
  name: "other",
  inputs: { came: type({ id: "string" }) },
});
const asks = workflow({
  name: "asks",
  version: "1",
  uses: [post],
  *run(flow) {
    yield* flow.approve("go");
    return "1";
  },
});
const asks2 = workflow({
  name: "asks",
  version: "2",
  previous: [asks],
  *run(flow) {
    yield* flow.approve("go");
    return 2;
  },
});
const now = { wait: false } as const;

test("a hub that is not there is a Failed that names it, and a worker tells it once", async () => {
  const hub = "http://127.0.0.1:9";
  const heard: string[] = [];
  const onWarning = (m: string): void => void heard.push(m);
  const app = connect({ hub, token: "x" });
  const all = [app.start(asks), app.open("x").output(), app.gates()];
  const codes = await Promise.all(all.map((one) => code(one)));
  expect(new Set(codes)).toEqual(new Set(["unreachable"]));
  await using _ = worker({ hub, token: "x", uses: [asks], onWarning });
  await Bun.sleep(1200);
  expect(heard).toHaveLength(1);
  expect(heard[0]).toContain(`the hub at ${hub} cannot be reached`);
});

test("push without waiting: refused at once where the definition says so, told where only the run knows", async () => {
  await using at = hubFor(asks);
  const { app, here, heard } = at;
  const run = await app.start(asks);
  const wrong = JSON.parse('{ "id": 5 }') as { id: string };
  const stranger = other.inputs.came({ id: "x" }, { id: "a" });
  expect(
    await code(
      (async () => {
        await run.push(post.inputs.came(wrong, { id: "a" }), now);
      })(),
    ),
  ).toBe("invalid-input");
  expect(await code(run.push(stranger, now))).toBe("unknown-module");
  // Nobody has taken the run, and this handle does not say what it is of.
  await app.open(run.id).push(stranger, now);
  await using _ = worker({ hub: here.url, token: "ex", uses: [asks] });
  await run.gate("go");
  await Bun.sleep(1500);
  expect(heard.join("\n")).toContain("did not take other:a (unknown-module)");
}, 10_000);

test("stop with no worker: it can leave what it says, and else tells what it waits for", async () => {
  await using at = hubFor(asks);
  const { app, here, heard } = at;
  const work = () => worker({ hub: here.url, token: "ex", uses: [asks] });
  const run = await app.start(asks);
  const later = await app.start(asks);
  {
    await using _ = work();
    await Promise.all([run.gate("go"), later.gate("go")]);
  }
  await later.stop("called off", now);
  const stopped = run.stop("called off");
  expect(await quick(stopped)).toBe("still waits");
  await Bun.sleep(3000);
  expect(heard.join("\n")).toContain("a worker to take what it was given");
  await using _ = work();
  await stopped;
  const ends = await Promise.all([run.settled(), later.settled()]);
  expect(ends.map((s) => s.error?.code)).toEqual(["stopped", "stopped"]);
}, 15_000);

test("a run that a worker takes up in another version than its caller's is told once", async () => {
  await using at = hubFor(asks);
  const { app, here, heard } = at;
  await using _ = worker({ hub: here.url, token: "ex", uses: [asks] });
  const run = await app.start(asks2);
  await (await run.gate("go")).approve();
  await run.output();
  expect(heard).toHaveLength(1);
  expect(heard[0]).toContain("bring a new version to the workers first");
  // Opened, and not begun, as one that has the other as its previous: that is meant.
  heard.length = 0;
  await app.open(asks2, run.id).output();
  expect(heard).toEqual([]);
});
