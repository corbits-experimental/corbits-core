import {
  jsonRef,
  type Cause,
  type Command,
  type Director,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { Book } from "./book.ts";
import type { Parts } from "./carried.ts";
import { Changed } from "./changed.ts";
import { end, hearStopped, stop, stopOf, unwind } from "./end.ts";
import { changedGate, durable } from "./format.ts";
import { hear } from "./hear.ts";
import { KeptFunctions } from "./kept.ts";
import { Replay, type DurableFunction } from "./replay.ts";
import {
  checkRead,
  isTried,
  othersGates,
  stoodOf,
  type Stood,
} from "./stood.ts";

// Runs the function on from where it stood, or parks the run where it no
// longer fits its log. Gives the function where it waits for more.
function goOn(
  book: Book,
  fn: DurableFunction,
  { seen, was }: Stood,
  kept?: Replay,
): Replay | undefined {
  try {
    checkRead(book.state);
    const replay = kept ?? new Replay(book, fn, seen);
    const ended = kept ? kept.goOn(book) : replay.run();
    if (ended === undefined) return replay;
    if ("error" in ended) {
      end(book, ended.error, replay.lastHanded);
      unwind(book);
      return undefined;
    }
    replay.leave();
    const output = jsonRef(ended.value ?? null);
    book.commands.push({ type: "complete", output });
  } catch (thrown) {
    if (!(thrown instanceof Changed)) throw thrown;
    park(book, thrown, { seen, was });
  }
  return undefined;
}

function park(book: Book, { problem }: Changed, { seen, was }: Stood): void {
  const { directorHash = "" } = book.state.status;
  const from = was === undefined ? {} : { was };
  book.note("parked", { problem, directorHash, ...from, seen });
  book.append("gate.opened", {
    gateId: changedGate(book.d.parked.length),
    type: "approval",
    request: { problem },
    parked: { directorHash, wentOnHash: was ?? directorHash },
  });
}

export function decide(
  fn: DurableFunction,
  state: RunState,
  cause: Cause,
  functions?: KeptFunctions,
  parts?: Parts,
): Command[] {
  const book = new Book(state, cause, parts);
  const kept = functions?.take(state);
  if (cause.type === "input" && cause.event.kind === "input.cancel") {
    for (const stepId of book.open()) {
      book.append("cancel.propagated", { stepId });
    }
    return book.commands;
  }
  const gateId = book.parkedAt;
  // Their answers would mean nothing to a function, and nobody else clears
  // them.
  const others = othersGates(book);
  const left = others.map((gate) => gate.gateId);
  const gates = gateId === undefined ? left : [gateId, ...left];
  const stood = stoodOf(book, others);
  const stopped = book.isEnded ? undefined : stopOf(cause, gates);
  if (stopped) {
    for (const id of gates) book.append("gate.cleared", { gateId: id });
    stop(book, stopped);
  }
  hear(book);
  if (book.isEnded) hearStopped(book);
  if (!stopped) {
    for (const id of left) book.append("gate.cleared", { gateId: id });
  }
  if (book.isEnded) {
    unwind(book);
    return book.commands;
  }
  // It is run at every cause, though nothing may be new to it: code that no
  // longer fits is then seen at the first cause it hears.
  if (gateId !== undefined && !isTried(book, gateId)) return book.commands;
  if (gateId !== undefined) book.append("gate.cleared", { gateId });
  const replay = goOn(book, fn, stood, kept);
  if (replay) functions?.put(state, book, replay);
  return book.commands;
}

export function durableDirector(
  id: string,
  hash: string,
  fn: DurableFunction,
  parts: Parts = {},
): Director {
  const modules = [durable, ...(parts.modules ?? [])];
  const functions = new KeptFunctions();
  return {
    ref: id,
    hash,
    ...parts,
    modules,
    decide: (state, cause) => decide(fn, state, cause, functions, parts),
  };
}
