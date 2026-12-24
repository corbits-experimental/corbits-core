import { jcsBytes } from "../../internal/shapes/jcs.ts";
import { blobName } from "../../internal/blobs/stored.ts";
import { open, sealingPair, seal } from "../cases/envelope.ts";
import { canonicalChunks, decode, encode, isBytes } from "./bytes.ts";
import type { Given, Json, JsonObject } from "./row.ts";

// What a row's names are bound to as it runs: the values minted for its
// `fresh` names, its templates, the answers it saved, the fixture its
// testee gave, and the key pairs it made. A one-key object whose key
// starts with `$` is an operator; `$literal` escapes a value holding one.

type Pair = Awaited<ReturnType<typeof sealingPair>>;

let minted = 0;

// What `$maybe` of a name bound to nothing resolves to: its key is dropped.
const NOTHING = Symbol("nothing") as unknown as Json;

function mint(name: string): string {
  minted += 1;
  const suffix = Math.random().toString(36).slice(2, 8);
  return `${name}-${minted.toString(36)}${suffix}`;
}

export const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// The operator of `value`, if it is one: its name and operand.
export function operatorOf(value: Json): [string, Json] | undefined {
  if (!isObject(value)) return undefined;
  const keys = Object.keys(value);
  const [key] = keys;
  if (keys.length !== 1 || key === undefined || !key.startsWith("$")) {
    return undefined;
  }
  return [key, value[key] ?? null];
}

export class Scope {
  readonly names = new Map<string, Json>();
  readonly keys = new Map<string, Pair>();
  readonly minted = new Set<string>();
  private readonly templates: Readonly<Record<string, Json>>;

  constructor(
    given: Given | undefined,
    readonly now: () => number,
  ) {
    for (const name of given?.fresh ?? []) {
      const value = mint(name);
      this.minted.add(value);
      this.names.set(name, value);
    }
    this.templates = given?.values ?? {};
  }

  async makeKeys(names: readonly string[]): Promise<void> {
    const pairs = await Promise.all(names.map(() => sealingPair()));
    for (const [i, name] of names.entries()) {
      const pair = pairs[i];
      if (pair === undefined) continue;
      this.keys.set(name, pair);
      this.names.set(name, { publicKey: pair.publicKey });
    }
  }

  save(name: string, value: Json): void {
    this.names.set(name, value);
  }

  // `name`, or `name/json/pointer` into it.
  async lookup(path: string): Promise<Json> {
    const [name = "", ...rest] = path.split("/");
    if (!this.names.has(name) && name in this.templates) {
      this.names.set(name, await this.resolve(this.templates[name] ?? null));
    }
    if (!this.names.has(name)) throw new Error(`${name} is bound to nothing`);
    return rest.reduce<Json>(
      (held, key) => {
        const part = key.replaceAll("~1", "/").replaceAll("~0", "~");
        const next = Array.isArray(held)
          ? held[Number(part)]
          : isObject(held)
            ? held[part]
            : undefined;
        if (next === undefined) throw new Error(`${path} names nothing`);
        return next;
      },
      this.names.get(name) ?? null,
    );
  }

  // A template with every operator in it replaced by its value.
  async resolve(template: Json): Promise<Json> {
    const operator = operatorOf(template);
    if (operator !== undefined) return this.apply(...operator);
    if (Array.isArray(template)) {
      return Promise.all(template.map((item) => this.resolve(item)));
    }
    if (!isObject(template)) return template;
    const entries = await Promise.all(
      Object.entries(template).map(
        async ([key, item]): Promise<[string, Json]> => [
          key,
          await this.resolve(item),
        ],
      ),
    );
    return Object.fromEntries(entries.filter(([, item]) => item !== NOTHING));
  }

  private async apply(name: string, operand: Json): Promise<Json> {
    switch (name) {
      case "$":
        return this.lookup(String(operand));
      case "$literal":
        return operand;
      case "$maybe":
        return this.lookup(String(operand)).catch(() => NOTHING);
      case "$with": {
        const parts = (await this.resolve(operand)) as JsonObject[];
        return Object.assign({}, ...parts) as JsonObject;
      }
      case "$jcsSize": {
        const values = (await this.resolve(operand)) as Json[];
        return values.reduce<number>((sum, one) => sum + jcsBytes(one), 0);
      }
      case "$blobName":
        return blobName(decode(await this.resolve(operand)));
      case "$byteLength":
        return decode(await this.resolve(operand)).length;
      case "$slice": {
        const [bytes, from, to] = (await this.resolve(operand)) as [
          Json,
          number,
          number?,
        ];
        return encode(decode(bytes).subarray(from, to));
      }
      case "$sha256":
        return sha256Hex(decode(await this.resolve(operand)));
      case "$asText":
        return new TextDecoder().decode(decode(await this.resolve(operand)));
      case "$open":
        return this.opened(await this.resolve(operand));
      case "$repeat": {
        const [text, times] = operand as [string, number];
        return text.repeat(times);
      }
      case "$join":
        return ((await this.resolve(operand)) as string[]).join("");
      case "$at":
        return new Date(this.now() + Number(operand)).toISOString();
      case "$seal":
        return this.sealed(await this.resolve(operand));
      default:
        return { [name]: await this.resolve(operand) };
    }
  }

  // An envelope opened with the private key of the row's pair `key`, as
  // its recipient would; one that does not open fails the
  // step.
  private async opened(operand: Json): Promise<Json> {
    const { key, envelope, aad } = operand as JsonObject;
    const pair = this.keys.get(String(key));
    if (pair === undefined) throw new Error(`no key pair ${String(key)}`);
    return encode(await open(pair.privateKey, String(envelope), String(aad)));
  }

  // An envelope sealed as `secrets.seal` seals one.
  private sealed(operand: Json): Promise<string> {
    const { to, plaintext, aad } = operand as JsonObject;
    return seal(String(to), decode(plaintext ?? null), String(aad));
  }
}

// Lowercase hex SHA-256, as `envelopeHash` and blob names write it.
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice());
  return new Uint8Array(digest).toHex();
}

// A request's bytes in the form a testee is sent: `{ "base64" }` for
// plain bytes, chunks for a stream.
export async function bytesFor(
  scope: Scope,
  template: Json | undefined,
): Promise<Json | undefined> {
  if (template === undefined) return undefined;
  const value = await scope.resolve(template);
  return isBytes(value) ? encode(decode(value)) : canonicalChunks(value);
}

// Byte encodings anywhere in a request, made canonical, so a testee only
// ever reads `{ "base64" }`.
export function canonicalBytes(value: Json): Json {
  if (isBytes(value)) return encode(decode(value));
  if (Array.isArray(value)) return value.map((item) => canonicalBytes(item));
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, canonicalBytes(item)]),
  );
}
