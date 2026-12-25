import { createHash } from "node:crypto";
import {
  isBearerToken,
  Labels,
  nameRefusal,
  parse,
  patternRefusal,
  type ExecutorCredential,
} from "@corbits-experimental/core-protocol";

// A credential's secret: the token itself, or the digest of it,
// `sha256-` and the lowercase hex of SHA-256 over the token's UTF-8, so a
// configuration file need not hold the token. Two digests let a token be
// rotated: both are taken until the old one is removed.
export type Secret =
  | { readonly token: string }
  | { readonly sha256: string | readonly [string, string] };

// Who a request comes from, as a static token or the application in front
// of the hub authenticated them: the principal id the log records as
// `principal`, the labels every run they start carries and every run they
// may see must carry, and whether they may erase and delete runs.
export interface Caller {
  readonly id: string;
  readonly scope?: Labels;
  readonly erase?: true;
}

// An operator's credential: `id` is the principal the hub records as
// `GateAnswer.principal` on their answers; `scope`, the labels of every run
// its holder starts and sees; `erase: true` lets its holder erase and
// delete runs, which no credential may without it.
export type OperatorToken = Caller & Secret;

// An executor's credential: `id` names the executor, its actor on every
// event it appends; `serves`, the directors whose runs it may claim and
// touch, `["*"]` for every one; `spawns`, the refs its runs may start as
// children, by default every one for a credential that serves `*` and none
// otherwise; `pools`, the pools whose runs it takes, each by its exact
// name, none by default; `scope`, labels every run it reaches carries.
export type ExecutorToken = ExecutorCredential & Secret;

export interface HubTokens {
  // May call every route; erase and delete a run only with `erase: true`.
  readonly operator?: readonly OperatorToken[];
  // May call `/work/*` and `/ports/*` only, as its credential allows
  //.
  readonly executor?: readonly ExecutorToken[];
}

const DIGEST = /^sha256-[0-9a-f]{64}$/u;

export function digestOf(token: string): string {
  return `sha256-${createHash("sha256").update(token).digest("hex")}`;
}

// The digests a secret is taken by; one that is not a secret throws why.
function digestsOf(at: string, secret: Partial<Secret>): string[] {
  const token = "token" in secret ? secret.token : undefined;
  const sha256 = "sha256" in secret ? secret.sha256 : undefined;
  if ((token === undefined) === (sha256 === undefined)) {
    throw new Error(`${at} needs a token or a sha256, and only one`);
  }
  if (token !== undefined) {
    if (typeof token === "string" && isBearerToken(token)) {
      return [digestOf(token)];
    }
    throw new TypeError(
      `${at}'s token must be a bearer token: letters, digits and -._~+/, then any =, and at least one before them`,
    );
  }
  const digests: unknown[] =
    typeof sha256 === "string" ? [sha256] : [...(sha256 ?? [])];
  const well = digests.every((d) => typeof d === "string" && DIGEST.test(d));
  if (digests.length === 0 || digests.length > 2 || !well) {
    throw new Error(
      `${at}'s sha256 must be one or two digests, each sha256- and 64 lowercase hex digits of SHA-256 over the token`,
    );
  }
  return digests as string[];
}

const RESERVED = "hub";

// Why the first item of a list that is wrong cannot be taken; an item that
// is no string is judged as an empty one.
function itemRefusal(
  items: readonly unknown[],
  refusalOf: (item: string) => { readonly message: string } | undefined,
): string | undefined {
  for (const item of items) {
    const why = refusalOf(typeof item === "string" ? item : "");
    if (why !== undefined) return why.message;
  }
  return undefined;
}

function patternsRefusal(at: string, patterns: unknown): string | undefined {
  if (!Array.isArray(patterns)) return `${at} must be a list of patterns`;
  const why = itemRefusal(patterns, patternRefusal);
  return why === undefined ? undefined : `${at}: ${why}`;
}

function poolsRefusal(at: string, pools: unknown): string | undefined {
  if (!Array.isArray(pools)) return `${at} must be a list of names`;
  const why = itemRefusal(pools, nameRefusal);
  if (why === undefined) return undefined;
  return `${at}: ${why}; a credential lists each pool by its name`;
}

function scopeRefusal(at: string, scope: unknown): string | undefined {
  if (scope === undefined) return undefined;
  const labels = parse(Labels, scope);
  return labels.ok ? undefined : `${at}: ${labels.issues.join("; ")}`;
}

// Why an executor credential cannot be taken, or undefined: it says what to
// change, and never holds the secret.
export function credentialRefusal(
  at: string,
  c: ExecutorCredential,
): string | undefined {
  const id = itemRefusal([c.id], nameRefusal);
  if (id !== undefined) return `${at}.id: ${id}`;
  if (c.id === RESERVED) {
    return `${at}.id: "hub" is the hub's own actor: give the executor another id`;
  }
  if (!Array.isArray(c.serves) || c.serves.length === 0) {
    return `${at} (${c.id}) needs serves: list the directors whose runs it runs, or ["*"] for every one`;
  }
  return (
    patternsRefusal(`${at}.serves`, c.serves) ??
    patternsRefusal(`${at}.spawns`, c.spawns ?? []) ??
    poolsRefusal(`${at}.pools`, c.pools ?? []) ??
    scopeRefusal(`${at}.scope`, c.scope)
  );
}

// A configured credential, with the digests its secret is taken by.
export interface Known<C> {
  readonly caller: C;
  readonly digests: readonly string[];
}

function known<C>(
  at: string,
  row: Partial<Secret>,
  caller: C,
  seen: Set<string>,
): Known<C> {
  const digests = digestsOf(at, row);
  for (const d of digests) {
    if (seen.has(d)) {
      throw new Error(
        `${at} has the secret of another credential: give each credential its own token`,
      );
    }
    seen.add(d);
  }
  return { caller, digests };
}

// An operator row's caller, or why it cannot be taken; it never holds the
// secret.
function operatorOf(i: number, row: OperatorToken): Caller {
  const at = `tokens.operator[${String(i)}]`;
  if (typeof row.id !== "string" || row.id === "") {
    throw new Error(`${at} needs an id, the principal its holder answers as`);
  }
  const { erase } = row as { readonly erase?: unknown };
  if (erase !== undefined && erase !== true) {
    throw new Error(`${at}.erase must be true, or left out`);
  }
  const { scope } = row;
  const why = scopeRefusal(`${at}.scope`, scope);
  if (why !== undefined) throw new Error(why);
  return {
    id: row.id,
    ...(scope === undefined ? {} : { scope }),
    ...(erase === true ? { erase } : {}),
  };
}

// The credentials the hub was configured with, checked when it is created,
// so a wrong one stops it starting rather than refusing requests.
export function knownTokens(tokens: HubTokens): {
  readonly operators: Known<Caller>[];
  readonly executors: Known<ExecutorCredential>[];
} {
  const seen = new Set<string>();
  const operators = (tokens.operator ?? []).map((row, i) =>
    known(`tokens.operator[${String(i)}]`, row, operatorOf(i, row), seen),
  );
  const ids = new Set<string>();
  const executors = (tokens.executor ?? []).map((row, i) => {
    const at = `tokens.executor[${String(i)}]`;
    const why = credentialRefusal(at, row);
    if (why !== undefined) throw new Error(why);
    if (ids.has(row.id)) {
      throw new Error(
        `${at}: executor ${row.id} is configured twice: give each executor one credential, its id its own`,
      );
    }
    ids.add(row.id);
    const { id, serves, spawns, pools, scope } = row;
    const credential: ExecutorCredential = {
      id,
      serves,
      ...(spawns === undefined ? {} : { spawns }),
      ...(pools === undefined ? {} : { pools }),
      ...(scope === undefined ? {} : { scope }),
    };
    return known(at, row, credential, seen);
  });
  return { operators, executors };
}
