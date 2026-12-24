import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  MAX_DEPTH,
  problemOf,
  type Failure,
  type Problem,
} from "@corbits-experimental/core-protocol";
import type { MiddlewareHandler } from "hono";
import type { Presented } from "@corbits-experimental/core-protocol";
import { bearer, forbidden, type Authenticated, type Refused } from "./auth.ts";

// A refusal of a call of the binding, which the transport that carried the
// call encodes with the call's codec.
export class Refusal {
  constructor(
    readonly status: number,
    readonly body: Problem,
  ) {}
}

export function refusal(
  status: number,
  error: string,
  detail?: string,
): Refusal {
  return new Refusal(status, {
    error,
    ...(detail === undefined ? {} : { detail }),
  });
}

// The caller of a call, authenticated and judged as when it arrived: a
// held call asks again before it answers, so a credential
// withdrawn while it waited is refused, with the 401 or 403 to answer.
export type Again = () => Promise<Authenticated | Refusal>;

export type CallerOf = (
  presented: Presented,
) => Promise<Authenticated | Refused | undefined>;

// Who presented this, if the binding (`binding`) or the operator route at
// `path` lets them in: 401 for no caller, 403 for one the call is not for.
export async function admitted(
  callerOf: CallerOf,
  presented: Presented,
  binding: boolean,
  path?: string,
): Promise<Authenticated | Refusal> {
  const caller = await callerOf(presented);
  if (caller === undefined) return refusal(401, "unauthorized");
  if ("refused" in caller) return refusal(401, "unauthorized", caller.refused);
  const why = forbidden(caller, binding, path);
  return why === undefined ? caller : refusal(403, "forbidden", why);
}

// What an operator route's request presented: its bearer token, and the
// request, whose body may be the proof of who sent it.
const presentedBy = (request: Request): Presented => {
  const token = bearer(request.headers.get("authorization"));
  return { ...(token === undefined ? {} : { token }), request };
};

interface Vars {
  readonly caller: Authenticated;
  readonly again: Again;
}

// The router, carrying the caller the auth middleware authenticated.
export type App = Hono<{ Variables: Vars }>;
export type Ctx = Context<{ Variables: Vars }>;

// Lets in a caller of an operator route that `callerOf` knows and the
// route allows, setting it and how to ask again; refuses any other, 401 or
// 403.
export function admission(
  callerOf: CallerOf,
): MiddlewareHandler<{ Variables: Vars }> {
  return async (c, next) => {
    const admit = () =>
      admitted(callerOf, presentedBy(c.req.raw), false, c.req.path);
    const caller = await admit();
    if (caller instanceof Refusal) return json(caller.body, caller.status);
    c.set("caller", caller);
    c.set("again", admit);
    await next();
  };
}

export function json(value: unknown, status = 200): Response {
  return Response.json(value, { status });
}

export function noContent(status = 204): Response {
  return new Response(null, { status });
}

// `error` names the kind of refusal; `detail`, when there is one, says what
// to fix in the words a runtime of `@corbits-experimental/core` throws for the
// same mistake.
export function problem(
  status: number,
  error: string,
  detail?: string,
): Response {
  const body: Problem = { error, ...(detail === undefined ? {} : { detail }) };
  return json(body, status);
}

export const badRequest = (detail: string): Response =>
  problem(400, "bad request", detail);

// A node procedure's refusal, as the HTTP binding answers it.
export function refused(failure: Failure): Response {
  const { status, body } = problemOf(failure);
  return json(body, status);
}

// The request's JSON body, or undefined when it has none or it does not
// parse; the route's check then answers 400.
export async function bodyOf(c: Ctx): Promise<unknown> {
  try {
    return (await c.req.json()) as unknown;
  } catch {
    return undefined;
  }
}

// An operation of the binding: its answer, or a Refusal; undefined
// answers 204.
export type Call<Req> = (
  req: Req,
  signal: AbortSignal,
  caller: Authenticated,
  again: Again,
) => Promise<unknown>;

// Whether JSON text nests deeper than MAX_DEPTH, told
// from its brackets outside strings, so a body that would is refused
// before anything parses or walks it.
function nestsTooDeep(text: string): boolean {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === "\\") i += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if ((char === "[" || char === "{") && ++depth > MAX_DEPTH) return true;
    else if (char === "]" || char === "}") depth -= 1;
  }
  return false;
}

// Refuses a body that nests deeper than any value may; the routes then read
// the text it read.
export const limitDepth: MiddlewareHandler = async (c, next) => {
  if (c.req.method !== "GET" && nestsTooDeep(await c.req.text())) {
    const detail = `the body nests deeper than ${String(MAX_DEPTH)} arrays and objects, which no value may`;
    return problem(400, "bad request", detail);
  }
  await next();
};

// The longest a held call (a pull, a claim) may wait.
export const MAX_WAIT_MS = 30_000;

// The largest request body the hub reads as a value: an append of many
// events, each up to the size an event may be. A blob's bytes are no
// value, and are bounded by `maxBlobBytes` instead.
export const MAX_BODY_BYTES = 64 * 1024 * 1024;

export const limitBody = bodyLimit({
  maxSize: MAX_BODY_BYTES,
  onError: () =>
    problem(
      413,
      "too large",
      `a request body is at most ${String(MAX_BODY_BYTES)} bytes`,
    ),
});
