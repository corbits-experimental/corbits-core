// What the meter steps over after each opcode, held against the binary format
// of the WebAssembly specification (5.4, Instructions), written out here by
// its groups: an opcode misread or left out hides code from the charge.

import { expect, test } from "bun:test";
import {
  immediates,
  PREFIX,
  Reader,
} from "../internal/definition/instructions.ts";

// Immediates as the specification has them, an index in two bytes, so that
// one read as a byte is seen.
const INDEX = [0x81, 0x01];
const EMPTY_BLOCK = [0x40];
const MEMARG = [0x02, ...INDEX];
const LABELS = [0x02, ...INDEX, 0x00, ...INDEX];
const FLOAT = [0x80, 0x80, 0x80, 0x80];

type Group = readonly [
  name: string,
  first: number,
  last: number,
  bytes: readonly number[],
];
const SPEC: readonly Group[] = [
  ["unreachable, nop", 0x00, 0x01, []],
  ["block, loop, if", 0x02, 0x04, EMPTY_BLOCK],
  ["else", 0x05, 0x05, []],
  ["end", 0x0b, 0x0b, []],
  ["br, br_if", 0x0c, 0x0d, INDEX],
  ["br_table", 0x0e, 0x0e, LABELS],
  ["return", 0x0f, 0x0f, []],
  ["call", 0x10, 0x10, INDEX],
  ["call_indirect", 0x11, 0x11, [...INDEX, ...INDEX]],
  ["drop, select", 0x1a, 0x1b, []],
  ["local.get, local.set, local.tee", 0x20, 0x22, INDEX],
  ["global.get, global.set", 0x23, 0x24, INDEX],
  ["loads", 0x28, 0x35, MEMARG],
  ["stores", 0x36, 0x3e, MEMARG],
  ["memory.size, memory.grow", 0x3f, 0x40, [0x00]],
  ["i32.const, i64.const", 0x41, 0x42, [0xff, 0x7f]],
  ["f32.const", 0x43, 0x43, FLOAT],
  ["f64.const", 0x44, 0x44, [...FLOAT, ...FLOAT]],
  ["comparisons of i32", 0x45, 0x4f, []],
  ["comparisons of i64", 0x50, 0x5a, []],
  ["comparisons of f32", 0x5b, 0x60, []],
  ["comparisons of f64", 0x61, 0x66, []],
  ["arithmetic of i32", 0x67, 0x78, []],
  ["arithmetic of i64", 0x79, 0x8a, []],
  ["arithmetic of f32", 0x8b, 0x98, []],
  ["arithmetic of f64", 0x99, 0xa6, []],
  ["conversions", 0xa7, 0xbf, []],
  ["sign extensions", 0xc0, 0xc4, []],
];
const PREFIXED: readonly Group[] = [
  ["saturating truncations", 0, 7, []],
  ["memory.init", 8, 8, [...INDEX, 0x00]],
  ["data.drop", 9, 9, INDEX],
  ["memory.copy", 10, 10, [0x00, 0x00]],
  ["memory.fill", 11, 11, [0x00]],
];

// What the meter answers of `op` with `bytes` after it, and how many it steps
// over; the bytes behind them end no number, so one step too far is seen.
function stepped(op: number, bytes: readonly number[]): unknown {
  const r = new Reader(new Uint8Array([...bytes, 0x80, 0x80, 0x80, 0x00]));
  try {
    return { sub: immediates(op, r), length: r.at };
  } catch (error) {
    return { refused: (error as { code?: unknown }).code };
  }
}

const groupOf = (groups: readonly Group[], code: number): Group | undefined =>
  groups.find(([, first, last]) => code >= first && code <= last);
const hex = (code: number): string => `0x${code.toString(16)}`;
const REFUSED = { refused: "unmeterable" };

test("every opcode is stepped over as the specification writes it, and one of no group here is refused", () => {
  const codes = Array.from({ length: 256 }, (_, op) => op);
  for (const op of codes.filter((code) => code !== PREFIX)) {
    const group = groupOf(SPEC, op);
    const [name = "none", , , bytes = []] = group ?? [];
    const expected = group ? { sub: -1, length: bytes.length } : REFUSED;
    expect([hex(op), name, stepped(op, bytes)]).toEqual([
      hex(op),
      name,
      expected,
    ]);
  }
});

test("every sub-opcode of 0xfc is too, those of tables among the refused", () => {
  for (const sub of Array.from({ length: 256 }, (_, n) => n)) {
    const group = groupOf(PREFIXED, sub);
    const [name = "none", , , bytes = []] = group ?? [];
    const written = sub < 0x80 ? [sub] : [sub, 0x01];
    const all = [...written, ...bytes];
    const expected = group ? { sub, length: all.length } : REFUSED;
    expect([hex(sub), name, stepped(PREFIX, all)]).toEqual([
      hex(sub),
      name,
      expected,
    ]);
  }
});
