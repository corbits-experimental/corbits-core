import { refusal } from "./refusal.ts";

// How a WebAssembly module is read for its meter (fuel.ts): its sections, and
// each instruction by a list of its own of instructions and their immediates.
// The engine may accept encodings that list does not know (a later feature
// reusing bits of an old immediate): whatever cannot be read exactly is
// refused, by what was found, since a misread can hide a loop from the charge.

export const PREFIX = 0xfc;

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

// Coded `unmeterable`, `found` what the meter found (r[abi.codes]).
export function refuse(op: string): never {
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

// Steps over the immediates of one instruction.
type Immediates = (r: Reader) => void;
const none: Immediates = () => {};
const oneIndex: Immediates = (r) => r.skip();
const twoIndices: Immediates = (r) => r.skip(2);
const labels: Immediates = (r) => r.skip(r.leb() + 1);
const ofBytes =
  (count: number): Immediates =>
  (r) => {
    r.at += count;
  };

// What follows each opcode, from the first to the last of a range. One that
// is in no range is refused.
const RANGES: readonly (readonly [number, number, Immediates])[] = [
  [0x00, 0x01, none],
  [0x02, 0x04, blockType],
  [0x05, 0x05, none],
  [0x0b, 0x0b, none],
  [0x0c, 0x0d, oneIndex],
  [0x0e, 0x0e, labels],
  [0x0f, 0x0f, none],
  [0x10, 0x10, oneIndex],
  [0x11, 0x11, twoIndices],
  [0x1a, 0x1b, none],
  [0x20, 0x24, oneIndex],
  [0x28, 0x3e, memarg],
  [0x3f, 0x42, oneIndex],
  [0x43, 0x43, ofBytes(4)],
  [0x44, 0x44, ofBytes(8)],
  [0x45, 0xc4, none],
];

const IMMEDIATES = new Map(
  RANGES.flatMap(([first, last, step]) =>
    Array.from(
      { length: last - first + 1 },
      (_, n) => [first + n, step] as const,
    ),
  ),
);

// Steps over one instruction's immediates, answering the sub-opcode of a
// 0xfc instruction and -1 for any other.
export function immediates(op: number, r: Reader): number {
  if (op === PREFIX) return prefixed(r);
  const step = IMMEDIATES.get(op);
  if (!step) refuse(`0x${op.toString(16).padStart(2, "0")}`);
  step(r);
  return -1;
}
