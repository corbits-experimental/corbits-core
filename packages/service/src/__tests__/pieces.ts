import { isFailed, memory } from "@corbits-experimental/core";
import type { AnyDirector } from "@corbits-experimental/core/node";
import { connect, hub, type Connected, type Hub } from "../index.ts";

export interface At extends AsyncDisposable {
  readonly here: Hub;
  readonly app: Connected;
  readonly heard: string[];
}
/** A hub with one operator and one worker's token, `ex`, for `serves`. */
export function hubFor(...serves: readonly (AnyDirector | string)[]): At {
  const heard: string[] = [];
  const here = hub({
    stores: memory(),
    operators: { op: { token: "op", erase: true } },
    workers: { w: { token: "ex", serves, pools: ["gpu"] } },
  });
  const app = connect({
    hub: here.url,
    token: "op",
    onWarning: (m) => heard.push(m),
  });
  return {
    here,
    app,
    heard,
    [Symbol.asyncDispose]: () => here[Symbol.asyncDispose](),
  };
}

export const code = async (p: PromiseLike<unknown>): Promise<unknown> => {
  try {
    return { gave: await p };
  } catch (error) {
    return isFailed(error) ? error.code : error;
  }
};
export const quick = <T>(p: Promise<T>): Promise<T | "still waits"> =>
  Promise.race([p, Bun.sleep(400).then(() => "still waits" as const)]);
