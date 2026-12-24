import type { RunReport } from "@corbits-experimental/core-protocol";
import { Failed } from "../failed.ts";
import type { Tool } from "../tool.ts";
import { unwrapped } from "../wrapped.ts";
import { callsIn } from "./calls.ts";
import { gateOf } from "./gate.ts";
import { givingTo } from "./giving.ts";
import { notErased, sameKind, standingOf, withCause } from "./standing.ts";
import type { Called, Gate, Run, Standing } from "./types.ts";
import { rested, told, wanted, type One } from "./waiting.ts";

const AGAIN = /-\d+$/u;

function gateNamed(
  gates: readonly Gate[],
  name: string | undefined,
): Gate | undefined {
  if (name === undefined) return gates[0];
  return (
    gates.find((g) => [g.name, g.id, g.call?.tool].includes(name)) ??
    // Asked a second time, a step has a number at its end.
    gates.find((g) => g.name.replace(AGAIN, "") === name)
  );
}

function endedWithout(
  s: Standing<unknown>,
  name: string | undefined,
  id: string,
): Failed {
  const which = name === undefined ? "" : ` ${name}`;
  const why = s.error ? `: ${s.error.message}` : "";
  const message = `the run ended (${s.status}) and no gate${which} is open${why}`;
  return new Failed({ code: "ended", message }, id);
}

/** What a report says of a run, to whom reads it as `one`. */
export function standingIn<Out>(
  { door, answers, id, d }: One,
  r: RunReport<unknown>,
): Standing<Out> {
  const gate = gateOf(door, answers, d);
  const gates = r.gates.map((g) => gate(g));
  return standingOf<Out>(r, gates, { d, isOurs: door.began(id) });
}

/** Refuses a run of another definition before anything is done with it; asks once. */
function kindOf({ door, id, d }: One): () => Promise<void> {
  let isSame = d === undefined;
  return async () => {
    if (isSame) return;
    sameKind(id, (await door.state(id)).status.directorRef, d);
    isSame = true;
  };
}

function readerOf<Out>(
  one: One,
  same: () => Promise<void>,
): Pick<Run<Out>, "settled" | "output" | "gate" | "gates"> {
  const { door, answers, id, d } = one;
  const gate = gateOf(door, answers, d);
  const standing = (r: RunReport<unknown>): Standing<Out> =>
    standingIn<Out>(one, r);
  return {
    settled: async () => {
      const s = standing(await told(one, () => rested(one)));
      if (s.error) await withCause(one, s.error);
      return s;
    },
    output: async () => {
      const s = await wanted(one, {
        code: "waits",
        read: (r) => {
          const at = standing(r);
          return at.status === "waiting" ? undefined : at;
        },
      });
      if (s.error) throw await withCause(one, s.error);
      return s.output;
    },
    gate: (name) =>
      wanted(one, {
        code: "no-such-gate",
        hint: `no gate${name === undefined ? "" : ` ${name}`} is open`,
        read: (r) => {
          const s = standing(r);
          if (s.status !== "waiting") throw endedWithout(s, name, id);
          return gateNamed(s.gates, name);
        },
      }),
    gates: async () => {
      await same();
      return (await door.gates({ runId: id }))
        .filter((g) => !answers.has(g))
        .map((g) => gate(g));
    },
  };
}

export function runOf<Out>(one: One): Run<Out> {
  const { door, answers, id, d } = one;
  const same = kindOf(one);
  const state: Run["state"] = async () => {
    await answers.past(id);
    const now = await door.state(id, d);
    sameKind(id, now.status.directorRef, d);
    return now;
  };
  // What an erased run gave, and what its calls did, is gone and not empty.
  const calls = async (what?: string | Tool): Promise<Called[]> => {
    const name = typeof what === "object" ? what.name : what;
    notErased(id, await state());
    const read = (content: unknown): unknown =>
      typeof what === "object" ? what.read(content) : unwrapped(content);
    return callsIn(await door.events(id))
      .filter((c) => name === undefined || c.tool === name)
      .map(({ content, ...c }) =>
        content === undefined ? c : Object.assign(c, { output: read(content) }),
      );
  };
  return {
    id,
    ...readerOf<Out>(one, same),
    ...givingTo(one, same),
    log: async (o) => {
      await same();
      await answers.past(id);
      return door.events(id, o);
    },
    events: async function* ({ from, signal } = {}) {
      await same();
      yield* door.watch(id, from, signal);
    },
    state,
    calls: calls as Run["calls"],
    bytes: async (...what) => {
      await same();
      return door.bytes(id, ...what);
    },
    delete: async () => {
      await same();
      await door.delete(id);
    },
  };
}
