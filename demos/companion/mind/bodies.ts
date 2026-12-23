// Where the mind's body children go, read from the mind's own log: the
// `children` view holds every body child it started, in the order spawned,
// with its pool, its input and how it ended. A body is lost once the
// latest of its children to end was ended by the node because the body
// did not serve it, which its code says either way: it never started
// (`schedule-to-start-exceeded`), or its body took it and died while it
// ran (`unserved-after-start`). The current body is the body of the latest
// child on a body that is not lost. A body that wakes is sent a child at
// once, so the latest child names the body the mind last heard from,
// unless that body has since been lost.
import { type } from "arktype";
import {
  refValue,
  spawnOrder,
  type ChildView,
  type RunState,
} from "@corbits-experimental/core-protocol";
import { BODY_REFS, type BodyRef } from "./config.ts";

export interface BodyChild {
  readonly childRunId: string;
  readonly ref: BodyRef;
  readonly body: string;
  // What the body was given, less its `body`.
  readonly payload: Readonly<Record<string, unknown>>;
  readonly status?: string;
  readonly code?: string;
}

const isBodyRef = (ref: string): ref is BodyRef =>
  (BODY_REFS as readonly string[]).includes(ref);

export function bodyChild(child: ChildView | undefined): BodyChild | undefined {
  if (!child || !isBodyRef(child.directorRef)) return undefined;
  const value = refValue(child.input);
  if (typeof value !== "object" || value === null) return undefined;
  const { body, ...payload } = value as Record<string, unknown>;
  if (typeof body !== "string") return undefined;
  return {
    childRunId: child.childRunId,
    ref: child.directorRef,
    body,
    payload,
    ...(child.status === undefined ? {} : { status: child.status }),
    ...(child.error?.code === undefined ? {} : { code: child.error.code }),
  };
}

// What a body's signal carries: which body sent it.
const Signalled = type({ body: "string" });

export const bodyOf = (payload: unknown): string | undefined =>
  Signalled.allows(payload) ? payload.body : undefined;

// A run's output in words: a text as it is, anything else as its JSON.
export function outputText(output: { readonly ref: string }): string {
  const value = refValue(output);
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function bodyChildren(state: RunState): BodyChild[] {
  return spawnOrder(state.children).flatMap((child) => bodyChild(child) ?? []);
}

function lastOf(
  children: readonly BodyChild[],
  body: string,
): BodyChild | undefined {
  return children.findLast((c) => c.body === body);
}

export function isLost(children: readonly BodyChild[], body: string): boolean {
  const ended = children.findLast(
    (c) => c.body === body && c.status !== undefined,
  );
  if (ended?.status !== "failed") return false;
  switch (ended.code) {
    case "schedule-to-start-exceeded":
    case "unserved-after-start":
      return true;
    default:
      return false;
  }
}

export function currentBody(
  children: readonly BodyChild[],
): string | undefined {
  return children.findLast((c) => !isLost(children, c.body))?.body;
}

export function isLastOf(
  children: readonly BodyChild[],
  child: BodyChild,
): boolean {
  return lastOf(children, child.body)?.childRunId === child.childRunId;
}

// What the mind knows of a body waking at `at`, read from its children:
// a wake's face carries the time it woke (`woke`), a line said the time it
// was made into sound (`saidAt`), and the proud face for a task done the
// task's run (`task`). Times are the log's own, so any worker reads the
// same facts from the same log.
export interface WakeFacts {
  readonly sinceSpokeMs?: number;
  readonly sinceWokeMs?: number;
  readonly wokeOn?: string;
  // The output of each task that finished since the previous wake.
  readonly finished: readonly string[];
  // The prompt of each question still waiting on the person.
  readonly waiting: readonly string[];
}

const timeOf = (value: unknown): number | undefined =>
  typeof value === "string" ? Date.parse(value) : undefined;

export function wakeFacts(state: RunState, at: string): WakeFacts {
  const now = Date.parse(at);
  const children = bodyChildren(state);
  const said = children.findLast((c) => c.payload["saidAt"] !== undefined);
  const woke = children.findLastIndex((c) => c.payload["woke"] !== undefined);
  const previous = children[woke];
  const spokeAt = timeOf(said?.payload["saidAt"]);
  const wokeAt = timeOf(previous?.payload["woke"]);
  const finished = children.slice(woke + 1).flatMap((c) => {
    const task = c.payload["task"];
    const output =
      typeof task === "string" ? state.children[task]?.output : undefined;
    return output ? [outputText(output)] : [];
  });
  const open = new Set(state.gates.map((g) => g.gateId));
  const asked = new Map(
    children
      .filter((c) => c.ref === "gate" && open.has(String(c.payload["gateId"])))
      .map((c) => [c.payload["gateId"], String(c.payload["prompt"] ?? "")]),
  );
  return {
    ...(spokeAt === undefined ? {} : { sinceSpokeMs: now - spokeAt }),
    ...(wokeAt === undefined || previous === undefined
      ? {}
      : { sinceWokeMs: now - wokeAt, wokeOn: previous.body }),
    finished,
    waiting: [...asked.values()],
  };
}

// A wake soon after the last one or after Pip last spoke, with nothing to
// tell, is the person picking the body up again: it needs no words.
export function isQuietWake(facts: WakeFacts, withinMs: number): boolean {
  const recent = (ms: number | undefined): boolean =>
    ms !== undefined && ms < withinMs;
  const news = facts.finished.length > 0 || facts.waiting.length > 0;
  return !news && (recent(facts.sinceSpokeMs) || recent(facts.sinceWokeMs));
}
