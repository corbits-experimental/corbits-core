import type { Type } from "arktype";
import {
  AppendRequest,
  Attachment,
  CancelRequest,
  chainContent,
  ClaimRequest,
  IsoTime,
  Labels,
  ListRunsRequest,
  NewEvent,
  parse,
  parseAppendRequest,
  parseNewInput,
  PullRequest,
  ReadRequest,
  readRun,
  redactOutcome,
  RenewRequest,
  RunId,
  StartRequest,
  ToolResult,
  Trigger,
  Turn,
  type Event,
} from "../index.ts";

// What the parsers take of a value, beside `event.parse`: an exported wire
// shape by its name, a `NewInput`, an append, what `readRun` refuses of a
// log before it folds it, and what `redactOutcome` keeps of an output. A refusal is the code `shape`, the one the
// parse rows use for a value not of its shape; the reference's issues are
// its own words.

const SHAPES: Readonly<Record<string, Type>> = {
  AppendRequest,
  Attachment,
  CancelRequest,
  ClaimRequest,
  IsoTime,
  Labels,
  ListRunsRequest,
  NewEvent,
  PullRequest,
  ReadRequest,
  RenewRequest,
  RunId,
  StartRequest,
  ToolResult,
  Trigger,
  Turn,
};

const verdict = (parsed: { ok: boolean }): unknown =>
  parsed.ok ? "accepted" : { refused: { code: "shape" } };

function shape(given: { shape: string; value: unknown }): unknown {
  const of = SHAPES[given.shape];
  if (of === undefined) throw new Error(`no shape ${given.shape}`);
  return verdict(parse(of, given.value));
}

// `readRun` of a log as written, unparsed, so a format it does not know
// reaches it: its refusal, code and message both, or `read`.
function read(given: { events: readonly unknown[] }): unknown {
  const got = readRun(given.events as readonly Event[]);
  return got.ok ? "read" : { error: got.error };
}

export const PARSE_SUBJECTS: Readonly<
  Record<string, (given: never) => unknown>
> = {
  "shape.parse": shape,
  "input.parse": (given: { value: unknown }) =>
    verdict(parseNewInput(given.value)),
  "log.parse-append": (given: { value: unknown }) =>
    verdict(parseAppendRequest(given.value)),
  "run.read": read,
  "integrity.chain-content": (given: { event: NewEvent }) =>
    chainContent(given.event),
  // What of a port's output the log records.
  "port.redact": (given: { port: string; op: string; output: unknown }) =>
    redactOutcome(
      given.port as never,
      given.op as never,
      given.output as never,
    ),
};
