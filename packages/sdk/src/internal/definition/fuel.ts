import { refusal } from "./refusal.ts";

// Fuel (function ABI 1): the module is rewritten to count its own work, since
// nothing in the engine can stop a wasm call from outside it. Each region (a
// function's body outside its loops, a loop's body outside the loops inside
// it) is charged its instruction count, plus the charge's own, each time it
// is entered. A branch goes backward only to a loop's start, so one pass
// through a region runs each of its instructions at most once and the fuel
// spent bounds the instructions run. A bulk memory instruction is charged one
// more per 16 bytes of its length. An instruction this file cannot step over
// is refused, never run unmetered.
//
// The meter only ever sees a module that validated as shipped, so no code in
// it can name the globals added here (they come after its own; ABI 1 imports
// none). It reads each instruction by its own list of instructions and their
// immediates, and the engine may accept encodings that list does not know (a
// later feature reusing bits of an old immediate): whatever it cannot read
// exactly it refuses, by what it found, since a misread can hide a loop from
// the charge.

export const FUEL = 1_000_000_000n;
// What the meter exports; a module may export no name beginning `corbits_`.
export const FUEL_GLOBAL = "corbits_fuel";
// The start function, run by the host inside the call so that what it
// spends is charged and a trap in it is reported like any other.
export const START = "corbits_start";

// The instructions of a charge that run when it does not trap.
const CHARGE_OWN = 9;
const BULK_SHIFT = 4n;
const LOOP = 0x03;
const PREFIX = 0xfc;
// memory.init, memory.copy, memory.fill: their length is on top of the stack.
const BULK = new Set([8, 10, 11]);
const BARE = new Set([0x00, 0x01, 0x05, 0x0b, 0x0f, 0x1a, 0x1b]);
// Sections that come after the global section, which is put before them.
const AFTER_GLOBALS = new Set([7, 8, 9, 10, 11, 12]);

const uleb = (value: number): number[] => {
  const out: number[] = [];
  let rest = value;
  do {
    const byte = rest & 0x7f;
    rest >>>= 7;
    out.push(rest === 0 ? byte : byte | 0x80);
  } while (rest !== 0);
  return out;
};

const sleb = (value: bigint): number[] => {
  const out: number[] = [];
  let rest = value;
  for (;;) {
    const byte = Number(rest & 0x7fn);
    rest >>= 7n;
    const sign = (byte & 0x40) !== 0;
    const done = (rest === 0n && !sign) || (rest === -1n && sign);
    out.push(done ? byte : byte | 0x80);
    if (done) return out;
  }
};

export class Reader {
  constructor(
    readonly bytes: Uint8Array,
    public at = 0,
  ) {}

  byte(): number {
    return this.bytes[this.at++]!;
  }

  leb(): number {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = this.byte();
      value += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) return value;
    }
  }

  skip(times = 1): void {
    for (let n = 0; n < times; n++) this.leb();
  }
}

// Coded `unmeterable`, `found` what the meter found (r[abi.codes]).
function refuse(op: string): never {
  throw refusal(
    `wasm: the library uses an instruction (${op}) that cannot be metered; build it without SIMD, threads, multiple memories, reference types, tail calls or exceptions (function ABI 1)`,
    "unmeterable",
    { found: op },
  );
}

// Steps over a 0xfc instruction's immediates, answering its sub-opcode.
function prefixed(r: Reader): number {
  const sub = r.leb();
  if (sub <= 7) return sub;
  if (sub === 8 || sub === 10) r.skip(2);
  else if (sub === 9 || sub === 11) r.skip();
  else refuse(`0xfc ${String(sub)}`);
  return sub;
}

// A block, loop or if's type: empty, a number type, or a type index, which
// is never negative. A reference type, which takes more bytes, is refused.
function blockType(r: Reader): void {
  const first = r.byte();
  if (first <= 0x40 || (first >= 0x7c && first <= 0x7f)) return;
  if (first < 0x80) refuse(`a block of type 0x${first.toString(16)}`);
  let last = first;
  while ((last & 0x80) !== 0) last = r.byte();
  if ((last & 0x40) !== 0) refuse("a block of a negative type index");
}

// A load or store's flags and offset. Bit 6 of the flags says a memory
// index follows them, which would shift every byte after it.
function memarg(r: Reader): void {
  if (r.leb() >= 0x40) refuse("a memory index on a load or store");
  r.skip();
}

// Steps over one instruction's immediates, answering the sub-opcode of a
// 0xfc instruction and -1 for any other.
function immediates(op: number, r: Reader): number {
  if (BARE.has(op) || (op >= 0x45 && op <= 0xc4)) return -1;
  if (op === PREFIX) return prefixed(r);
  if (op === 0x0e) r.skip(r.leb() + 1);
  else if (op >= 0x02 && op <= 0x04) blockType(r);
  else if (op >= 0x28 && op <= 0x3e) memarg(r);
  else if (op === 0x11) r.skip(2);
  else if (op === 0x43 || op === 0x44) r.at += op === 0x43 ? 4 : 8;
  else if (
    (op >= 0x0c && op <= 0x0d) ||
    op === 0x10 ||
    (op >= 0x20 && op <= 0x24) ||
    (op >= 0x3f && op <= 0x42)
  ) {
    r.skip();
  } else refuse(`0x${op.toString(16).padStart(2, "0")}`);
  return -1;
}

interface Op {
  readonly start: number;
  readonly end: number;
  readonly op: number;
  readonly sub: number;
  // The region a loop opcode opens; for any other, the one it is in.
  readonly region: number;
}

// Each instruction's span, and how many instructions each region holds.
function regions(r: Reader): { ops: Op[]; counts: number[] } {
  const ops: Op[] = [];
  const counts = [0];
  const open = [0];
  // For each block open, whether it is a loop.
  const blocks: boolean[] = [];
  while (r.at < r.bytes.length) {
    const start = r.at;
    const op = r.byte();
    const sub = immediates(op, r);
    let region = open.at(-1)!;
    counts[region]! += 1;
    if (op === LOOP) {
      region = counts.push(0) - 1;
      open.push(region);
      blocks.push(true);
    } else if (op === 0x02 || op === 0x04) blocks.push(false);
    else if (op === 0x0b && blocks.pop() === true) open.pop();
    ops.push({ start, end: r.at, op, sub, region });
  }
  return { ops, counts };
}

// fuel -= <amount>; if fuel < 0, trap.
// prettier-ignore
const charge = (fuel: number[], amount: number[]): number[] => [
  0x23, ...fuel, ...amount, 0x7d, 0x24, ...fuel,
  0x23, ...fuel, 0x42, 0x00, 0x53, 0x04, 0x40, 0x00, 0x0b,
];

function meterBody(body: Uint8Array, fuel: number[], scratch: number[]) {
  const r = new Reader(body);
  for (let groups = r.leb(); groups > 0; groups--) {
    r.skip();
    // A reference type may take more than one byte.
    const local = r.byte();
    if (local < 0x7c || local > 0x7f) {
      refuse(`a local of type 0x${local.toString(16)}`);
    }
  }
  const { ops, counts } = regions(r);
  const fixed = (region: number): number[] =>
    charge(fuel, [0x42, ...sleb(BigInt(counts[region]! + CHARGE_OWN))]);
  // The length is on top of the stack: park it, charge for it, put it back.
  const length = [0x23, ...scratch, 0xad, 0x42, ...sleb(BULK_SHIFT), 0x88];
  const bulk = [0x24, ...scratch, ...charge(fuel, length), 0x23, ...scratch];
  const out = [...body.subarray(0, ops[0]!.start), ...fixed(0)];
  for (const { start, end, op, sub, region } of ops) {
    if (op === PREFIX && BULK.has(sub)) out.push(...bulk);
    for (let at = start; at < end; at++) out.push(body[at]!);
    if (op === LOOP) out.push(...fixed(region));
  }
  return Uint8Array.from(out);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function sectionsOf(
  bytes: Uint8Array,
): { id: number; body: Uint8Array }[] {
  const r = new Reader(bytes, 8);
  const sections: { id: number; body: Uint8Array }[] = [];
  while (r.at < bytes.length) {
    const id = r.byte();
    const size = r.leb();
    sections.push({ id, body: bytes.subarray(r.at, r.at + size) });
    r.at += size;
  }
  return sections;
}

// A vector section with `n` entries, written out in `added`, appended.
function appended(body: Uint8Array, n: number, added: number[]): Uint8Array {
  const r = new Reader(body);
  const count = r.leb();
  return Uint8Array.from([
    ...uleb(count + n),
    ...body.subarray(r.at),
    ...added,
  ]);
}

function meterCode(code: Uint8Array, fuel: number[], scratch: number[]) {
  const r = new Reader(code);
  const count = r.leb();
  const parts = [Uint8Array.from(uleb(count))];
  for (let i = 0; i < count; i++) {
    const size = r.leb();
    const body = meterBody(code.subarray(r.at, r.at + size), fuel, scratch);
    r.at += size;
    parts.push(Uint8Array.from(uleb(body.length)), body);
  }
  return concat(parts);
}

const exportOf = (name: string, kind: number, index: number[]): number[] => {
  const text = [...new TextEncoder().encode(name)];
  return [...uleb(text.length), ...text, kind, ...index];
};

// The module rewritten to count its fuel: a mutable i64 global, exported as
// `corbits_fuel` and starting at FUEL, an i32 global the bulk charge parks a
// length in, and the start function, if any, exported as `corbits_start`.
export function meter(bytes: Uint8Array): Uint8Array {
  const sections = sectionsOf(bytes);
  const globals = sections.find((s) => s.id === 6);
  const own = globals === undefined ? 0 : new Reader(globals.body).leb();
  const fuel = uleb(own);
  const scratch = uleb(own + 1);
  // prettier-ignore
  const added = [0x7e, 0x01, 0x42, ...sleb(FUEL), 0x0b, 0x7f, 0x01, 0x41, 0x00, 0x0b];
  const start = sections.find((s) => s.id === 8)?.body;
  const exports = exportOf(FUEL_GLOBAL, 0x03, fuel);
  if (start !== undefined) exports.push(...exportOf(START, 0x00, [...start]));
  const parts = [bytes.subarray(0, 8)];
  const put = (id: number, body: Uint8Array): void => {
    parts.push(Uint8Array.from([id, ...uleb(body.length)]), body);
  };
  let placed = globals !== undefined;
  for (const { id, body } of sections) {
    if (!placed && AFTER_GLOBALS.has(id)) {
      put(6, Uint8Array.from([2, ...added]));
      placed = true;
    }
    if (id === 6) put(6, appended(body, 2, added));
    else if (id === 7)
      put(7, appended(body, start === undefined ? 1 : 2, exports));
    else if (id === 10) put(10, meterCode(body, fuel, scratch));
    else if (id !== 8) put(id, body);
  }
  return concat(parts);
}
