import {
  AckRequest,
  AcquireRequest,
  GetBlobRequest,
  HeadRequest,
  parse,
  parseAppendRequest,
  PullRequest,
  PutBlobHead,
  ReadRequest,
  ReleaseRequest,
  RenewRequest,
  StatBlobsRequest,
  type AppendRequest,
  type Parsed,
} from "@corbits-experimental/core-protocol";

// Request checks, all through the protocol's parsers. Each gives the
// request's own type, or the parser's message, which a 400 carries as
// `detail`.

export type Checked<T> = { ok: true; value: T } | { ok: false; detail: string };

export type Check<T> = (body: unknown) => Checked<T>;

type Schema = Parameters<typeof parse>[0];

function checked<T>(parsed: Parsed<T>): Checked<T> {
  return parsed.ok ? parsed : { ok: false, detail: parsed.issues.join("; ") };
}

export const checker =
  <S extends Schema>(schema: S): Check<S["infer"]> =>
  (body) =>
    checked(parse(schema, body));

function isBody(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// `POST /runs/:id/inputs` carries an event from outside, whose id is its
// identity at its source: one without is refused, since
// an id minted per delivery would append a retried post twice.
export function inputIdGiven(body: unknown): Checked<unknown> {
  const data = isBody(body) ? body["data"] : undefined;
  if (!isBody(data) || data["inputId"] !== undefined) {
    return { ok: true, value: body };
  }
  const kind = String((body as Record<string, unknown>)["kind"]);
  const detail = `input: ${kind} needs data.inputId, the event's id at its source, the same each time it is sent`;
  return { ok: false, detail };
}

// The bodies of the executor's port operations, one-to-one with the
// ports' request schemas. `parseAppendRequest` adds what
// the schema cannot say: each event names the run, and an append that
// writes names `expectedSeq`.
export const PORT_BODIES = {
  append: (body: unknown): Checked<AppendRequest> =>
    checked(parseAppendRequest(body)),
  read: checker(ReadRequest),
  head: checker(HeadRequest),
  acquire: checker(AcquireRequest),
  renew: checker(RenewRequest),
  release: checker(ReleaseRequest),
  pull: checker(PullRequest),
  ack: checker(AckRequest),
  putBlob: checker(PutBlobHead),
  getBlob: checker(GetBlobRequest),
  statBlobs: checker(StatBlobsRequest),
};

// A query parameter as a count of at least `min`; absent is undefined.
export function queryCount(
  name: string,
  value: string | undefined,
  min: number,
): Checked<number | undefined> {
  if (value === undefined) return { ok: true, value };
  const count = /^\d+$/u.test(value) ? Number(value) : Number.NaN;
  if (Number.isSafeInteger(count) && count >= min) {
    return { ok: true, value: count };
  }
  const detail = `${name} must be an integer of at least ${String(min)}`;
  return { ok: false, detail };
}
