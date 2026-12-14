import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { portDescriptions } from "../../scripts/port-descriptions.ts";
import * as exported from "../index.ts";
import {
  ANSWER_DEFS,
  type StatBlobsAnswer,
} from "../internal/ports/answers.ts";
import type { Blobs } from "../internal/ports/blobs.ts";
import type { Crypto } from "../internal/ports/crypto.ts";
import type { CRYPTO_DESCRIBED } from "../internal/ports/describe-crypto.ts";
import { DESCRIBED } from "../internal/ports/describe.ts";
import { allowedBy } from "./json-schema-oracle.ts";

// The port descriptions are generated from the operation
// tables, and the tables are held to the port interfaces here: by the
// compiler, every member of every storage port has a row and every row a
// member, whose request and answer are the row's defs, with the idioms the
// description leaves to the language mapped (an absent answer is null,
// bytes travel beside the head).

type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
type Plain<T> = T extends readonly (infer I)[]
  ? Plain<I>[]
  : T extends object
    ? { -readonly [K in keyof T]: T[K] }
    : T;

type Ports = {
  "log-store": exported.LogStore;
  lease: exported.Lease;
  inbox: exported.Inbox;
  blobs: Blobs;
};
type Rows = typeof DESCRIBED;
type Shapes = typeof SHAPES;
type Shape<D> = D extends keyof Shapes ? Shapes[D]["infer"] : never;

const SHAPES = {
  ...ANSWER_DEFS,
  AppendRequest: exported.AppendRequest,
  ReadRequest: exported.ReadRequest,
  HeadRequest: exported.HeadRequest,
  ListRunsRequest: exported.ListRunsRequest,
  DeleteRunRequest: exported.DeleteRunRequest,
  AcquireRequest: exported.AcquireRequest,
  RenewRequest: exported.RenewRequest,
  ReleaseRequest: exported.ReleaseRequest,
  AbandonedRequest: exported.AbandonedRequest,
  HolderRequest: exported.HolderRequest,
  PushRequest: exported.PushRequest,
  PullRequest: exported.PullRequest,
  AckRequest: exported.AckRequest,
  WaitingRequest: exported.WaitingRequest,
  GetBlobRequest: exported.GetBlobRequest,
  StatBlobsRequest: exported.StatBlobsRequest,
  DeleteBlobsRequest: exported.DeleteBlobsRequest,
  Event: exported.Event,
  NewInput: exported.NewInput,
  BlobHead: exported.BlobHead,
  PutBlobResult: exported.PutBlobResult,
};

// The answers no def names, as the port types write them.
type Unnamed = {
  "log-store.head": number;
  "blobs.stat": (typeof StatBlobsAnswer.infer extends (infer I)[]
    ? Exclude<I, null> | undefined
    : never)[];
};

type AnswerOf<K extends keyof Rows, A> = A extends { def: infer D }
  ? A extends { list: true }
    ? Shape<D>[]
    : A extends { orNull: true }
      ? Shape<D> | undefined
      : Shape<D>
  : K extends keyof Unnamed
    ? Unnamed[K]
    : void;

type PortOf<K> = K extends `${infer P}.${string}` ? P : never;
type Member<K extends keyof Rows> = Ports[PortOf<K> &
  keyof Ports][Rows[K]["method"] & keyof Ports[PortOf<K> & keyof Ports]];
type Fn<F> = F extends (...args: infer A) => Promise<infer R>
  ? { request: A[0]; answer: R }
  : never;
// Bytes are not JSON: a put's and a get's travel beside their head.
type Head<T> = T extends { bytes: unknown } ? Omit<T, "bytes"> : T;

type RequestAgrees<K extends keyof Rows> = Rows[K] extends { request: infer D }
  ? Same<Plain<Head<Fn<Member<K>>["request"]>>, Plain<Shape<D>>>
  : true;
type AnswerAgrees<K extends keyof Rows> = Same<
  Plain<Head<Fn<Member<K>>["answer"]>>,
  Plain<AnswerOf<K, Rows[K]["answer"]>>
>;
type MethodsOf<P extends string> = {
  [K in keyof Rows]: K extends `${P}.${string}` ? Rows[K]["method"] : never;
}[keyof Rows];

const requests: { [K in keyof Rows]: RequestAgrees<K> } = mapAll(true as const);
const answers: { [K in keyof Rows]: AnswerAgrees<K> } = mapAll(true as const);
const members: { [P in keyof Ports]: Same<keyof Ports[P], MethodsOf<P>> } = {
  "log-store": true,
  lease: true,
  inbox: true,
  blobs: true,
};
const crypto: Same<
  keyof Crypto,
  (typeof CRYPTO_DESCRIBED)[keyof typeof CRYPTO_DESCRIBED]["method"]
> = true;

function mapAll<V>(value: V): { [K in keyof Rows]: V } {
  return Object.fromEntries(
    Object.keys(DESCRIBED).map((key) => [key, value]),
  ) as { [K in keyof Rows]: V };
}

test("every storage port's interface has a row for each member and a member for each row, whose request and answer are the row's defs, and crypto's likewise [port.requests.schemas]", () => {
  expect(
    [requests, answers, members, crypto].flatMap((each) => Object.values(each)),
  ).not.toContain(false);
});

const SCHEMA = new URL("../../schema/", import.meta.url);
const read = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(path, SCHEMA), "utf8"));

test("schema/ports/<port>.port.json is what `bun run schema` writes, for every port", () => {
  for (const [port, description] of Object.entries(portDescriptions())) {
    expect(read(`ports/${port}.port.json`)).toEqual(description);
  }
});

test("every port description is one port.schema.json allows, each def it names is in protocol.schema.json, and each rule it cites is a rule", () => {
  const meta = read("port.schema.json") as object;
  const { $defs } = read("protocol.schema.json") as {
    $defs: Record<string, unknown>;
  };
  const rules = ruleIds();
  for (const [port, description] of Object.entries(portDescriptions())) {
    expect({ port, allowed: allowedBy(meta, description) }).toEqual({
      port,
      allowed: true,
    });
    const text = JSON.stringify(description);
    const defs = [...text.matchAll(/#\/\$defs\/([^"]+)"/gu)].map(([, d]) => d);
    expect(defs.filter((def) => !((def ?? "") in $defs))).toEqual([]);
    const cited = (
      description as { operations: { rules: string[] }[] }
    ).operations.flatMap((op) => op.rules);
    expect(cited.filter((id) => !rules.has(id))).toEqual([]);
  }
});

function ruleIds(): Set<string> {
  const root = new URL("../conformance/rules/", import.meta.url);
  const files = new Bun.Glob("**/*.jsonl").scanSync(root.pathname);
  return new Set(
    [...files].flatMap((file) =>
      readFileSync(new URL(file, root), "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => (JSON.parse(line) as { id: string }).id),
    ),
  );
}
