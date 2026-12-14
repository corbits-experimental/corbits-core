// Pools through the hub (rules `run.pool.*`) as one process holds them: a pool
// that is no name stops the hub being made, and what `POST /work/directors`
// answers is one process's memory. Who is offered which pooled run is data
// (conformance hub/http-pools.jsonl).

import { expect, test } from "bun:test";
import type {
  RunId,
  ServedDirectors,
} from "@corbits-experimental/core-protocol";
import { call, memoryHub } from "./index.ts";

const GPU = "gpu-executor-token-0123456789";
const DEVICE = "device-executor-token-0123456789";
const executors = [
  { id: "gpu", token: GPU, serves: ["*"], pools: ["gpu"] },
  { id: "device", token: DEVICE, serves: ["device/*"] },
];

const claimAs = async (
  hub: ReturnType<typeof memoryHub>["hub"],
  token: string,
): Promise<RunId[]> =>
  (
    await call<{ runIds: RunId[] }>(
      hub,
      "POST",
      "/work/claim",
      { format: 1, max: 10 },
      token,
    )
  ).body.runIds;

test("a credential listing a pool that is no name is refused when the hub is made [hub.auth.pools.name.tokens]", () => {
  expect(() =>
    memoryHub({
      executors: [{ id: "bad", token: GPU, serves: ["*"], pools: ["GPU"] }],
    }),
  ).toThrow('tokens.executor[1].pools: "GPU" is not a name');
});

test("the answer of `POST /work/directors` is one hub process's memory: of two hub processes over one set of stores, each answers only the executors whose claims it heard, so a caller behind several asks each and joins the answers, and one started later has heard none: nothing of it persists [hub.directors.one-process]", async () => {
  const first = memoryHub({ executors });
  const second = memoryHub({ executors, ports: first.ports });
  await claimAs(first.hub, GPU);
  await claimAs(second.hub, DEVICE);
  const heard = async (hub: typeof first.hub): Promise<string[]> => {
    const seen = await call<ServedDirectors>(hub, "POST", "/work/directors");
    return seen.body.executors.map((executor) => executor.executorId);
  };
  expect(await heard(first.hub)).toEqual(["gpu"]);
  expect(await heard(second.hub)).toEqual(["device"]);
  const third = memoryHub({ executors, ports: first.ports });
  expect(await heard(third.hub)).toEqual([]);
});
