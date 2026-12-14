// The demo's credentials: made at random the first time a data directory
// needs them, written there readable by its owner alone, and kept for every
// later launch on that directory, so a device built with its body's tokens
// keeps working; made anew only when asked. Handed to each process through
// its environment and never printed: only their names are. They are kept as
// `NAME=value` lines, a file no formatter or linter of the repo reads.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BODIES, type Body } from "./config.ts";

export const MINDS = ["mind-a", "mind-b"] as const;
export type Mind = (typeof MINDS)[number];

export interface Credentials {
  readonly operator: string;
  // The keeper's operator credential, which only erases recordings.
  readonly keeper: string;
  readonly minds: Readonly<Record<Mind, string>>;
  // Each body holds two: an executor token for the runs of its pool, and
  // a principal token for what the person does on it.
  readonly bodies: Readonly<
    Record<Body, { readonly executor: string; readonly principal: string }>
  >;
}

// 192 random bits in the b64token charset.
const secret = (): string => randomBytes(24).toString("base64url");

export const credentialsFile = (dataDir: string): string =>
  join(dataDir, "credentials.env");

// The names a body's two tokens are kept under.
export const bodyEntries = (
  body: Body,
): { readonly executor: string; readonly principal: string } => ({
  executor: `body-${body}`,
  principal: `person-${body}`,
});

// Every holder's name, in the order the file lists them.
const NAMES: readonly string[] = [
  "operator",
  "keeper",
  ...MINDS,
  ...BODIES.flatMap((b) => {
    const entries = bodyEntries(b);
    return [entries.executor, entries.principal];
  }),
];

function readEntries(dataDir: string): Map<string, string> {
  const file = credentialsFile(dataDir);
  if (!existsSync(file)) return new Map();
  return new Map(
    readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [
        line.slice(0, line.indexOf("=")),
        line.slice(line.indexOf("=") + 1),
      ]),
  );
}

function fromEntries(held: ReadonlyMap<string, string>): Credentials {
  const get = (name: string): string => {
    const value = held.get(name);
    if (value === undefined) throw new Error(`no credential for ${name}`);
    return value;
  };
  return {
    operator: get("operator"),
    keeper: get("keeper"),
    minds: { "mind-a": get("mind-a"), "mind-b": get("mind-b") },
    bodies: Object.fromEntries(
      BODIES.map((b) => [
        b,
        {
          executor: get(bodyEntries(b).executor),
          principal: get(bodyEntries(b).principal),
        },
      ]),
    ) as Credentials["bodies"],
  };
}

export interface Held {
  readonly credentials: Credentials;
  // The names given a new token by this call: every name when the file was
  // new or `renew` was asked, none when the file held them all.
  readonly made: readonly string[];
}

// The data directory's credentials: those its file holds, a new token for
// any name it lacks, or new tokens for every name with `renew`, which
// invalidates every token a device was built with.
export function holdCredentials(
  dataDir: string,
  options: { readonly renew: boolean },
): Held {
  const held = options.renew ? new Map<string, string>() : readEntries(dataDir);
  const made = NAMES.filter((name) => !held.has(name));
  if (made.length > 0) {
    for (const name of made) held.set(name, secret());
    const lines = NAMES.map((name) => `${name}=${held.get(name) ?? ""}\n`);
    writeFileSync(credentialsFile(dataDir), lines.join(""), { mode: 0o600 });
  }
  return { credentials: fromEntries(held), made };
}

export function readCredentials(dataDir: string): Credentials {
  return fromEntries(readEntries(dataDir));
}
