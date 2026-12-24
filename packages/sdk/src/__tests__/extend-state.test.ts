// `extend` hands the director it wraps the state without the layer's own
// timers, gates and intents in flight.

import { expect, test } from "bun:test";
import type { Director } from "@corbits-experimental/core-protocol";
import { defineAgent, extend } from "../internal/lower.ts";
import { at, type Log, STARTED } from "./log.ts";
import { begun, reply, source, tools, usage, user } from "./agent-fixtures.ts";

// What the director a layer wraps sees of the state: every id the layer
// minted is gone, the wrapped director's own stay.
interface Seen {
  readonly timers: string[];
  readonly gates: string[];
  readonly inFlight: string[];
}
const seenBy = (seen: Seen[]): Director => ({
  ref: "spy",
  hash: "h",
  decide: (state) => {
    seen.push({
      timers: state.timers.map((t) => t.timerId),
      gates: state.gates.map((g) => g.gateId),
      inFlight: state.inFlight.map((i) => i.data.intentId),
    });
    return [];
  },
});
const inferenceInput = {
  source,
  turns: [user("Shorten this", 1)],
  tools,
  options: {},
};
type Kind = "timer" | "gate" | "intent";
const mint = (log: Log, kind: Kind, id: string): void => {
  if (kind === "timer") {
    log.decision({ kind: "timer.set", data: { timerId: id, at: at(30) } });
  } else if (kind === "gate") {
    log.decision({ kind: "gate.opened", data: { gateId: id, type: "answer" } });
  } else {
    log.intent("inference", "complete", inferenceInput, id);
  }
};
const KINDS: readonly Kind[] = ["timer", "gate", "intent"];
const mintAll = (log: Log, ids: readonly string[]): void => {
  for (const id of ids)
    for (const kind of KINDS) mint(log, kind, `${id}-${kind}`);
};
const hiddenRows: {
  name: string;
  layers: string[];
  mint: (log: Log) => void;
  sees: Seen;
}[] = [
  {
    name: "the state `inner` decides on holds no timer whose id begins `<id>__`; the director's own stays [sdk.extend.inner.state]",
    layers: ["w"],
    mint: (log) => {
      mint(log, "timer", "own");
      mint(log, "timer", "w__ping");
    },
    sees: { timers: ["own"], gates: [], inFlight: ["infer-2"] },
  },
  {
    name: "the state `inner` decides on holds no gate whose id begins `<id>__`; the director's own stays [sdk.extend.inner.state]",
    layers: ["w"],
    mint: (log) => {
      mint(log, "gate", "own");
      mint(log, "gate", "w__ask");
    },
    sees: { timers: [], gates: ["own"], inFlight: ["infer-2"] },
  },
  {
    name: "the state `inner` decides on holds no intent in flight whose id begins `<id>__`; the director's own stays [sdk.extend.inner.state]",
    layers: ["w"],
    mint: (log) => mint(log, "intent", "w__infer"),
    sees: { timers: [], gates: [], inFlight: ["infer-2"] },
  },
  {
    name: "under two layers the state `inner` decides on holds neither layer's timers, gates or intents in flight [sdk.extend.inner.state]",
    layers: ["inner", "outer"],
    mint: (log) => mintAll(log, ["own", "inner__x", "outer__x"]),
    sees: {
      timers: ["own-timer"],
      gates: ["own-gate"],
      inFlight: ["infer-2", "own-intent"],
    },
  },
];

for (const row of hiddenRows) {
  test(row.name, () => {
    const seen: Seen[] = [];
    const wrapped = row.layers.reduce<Director>(
      (director, id) =>
        extend(director, { id, decide: ({ inner: next }) => next() }),
      seenBy(seen),
    );
    const { log } = begun();
    row.mint(log);
    wrapped.decide(log.state(), STARTED);
    expect(seen).toEqual([row.sees]);
  });
}

test("an agent whose layer has a timer unfired does not wait on it: a message is answered with an inference request [sdk.extend.inner.state]", () => {
  const chat = defineAgent({
    id: "chat",
    systemPrompt: "Be brief.",
    conversation: "open",
  });
  const timed = extend(chat, {
    id: "nudge",
    decide: ({ inner: next }) => next(),
  });
  const { log, first } = begun();
  log.outcome(first, {
    ok: true,
    output: { turn: reply, usage, stopReason: "end" },
  });
  log.decision({ kind: "turn.appended", data: { turn: reply } });
  log.decision({
    kind: "timer.set",
    data: { timerId: "nudge__ping", at: at(30) },
  });
  const message = log.cause({
    kind: "input.message",
    data: { inputId: "m1", message: { content: "Again?" } },
  });
  const kinds = timed
    .decide(log.state(), message)
    .map((c) => (c.type === "append" ? c.event.kind : c.type));
  expect(kinds).toEqual(["turn.appended", "issue"]);
});
