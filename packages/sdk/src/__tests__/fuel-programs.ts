// Random programs written from the engine's grammar, not the meter's
// table, for the meter's differential test. One seed makes one program; made
// `counting`, the same program adds one to the exported global `count`
// before each instruction, so it says how many instructions ran. `multi`
// lets a load name its memory the way multiple memories allow, which the
// meter must refuse.

import { section, sleb, text, uleb, vec } from "./wasm-fixtures.ts";

const HELPERS = 3;
// count += 1
const INC = [0x23, 1, 0x42, 1, 0x7c, 0x24, 1];
const CONSTS = [0, 1, -1, 7, 127, 128, 4095, 65_536, 0x7fff_ffff, -0x8000_0000];
// add, sub, mul, and, or, xor, shl, eq, lt_s
const BINARY = [0x6a, 0x6b, 0x6c, 0x71, 0x72, 0x73, 0x74, 0x46, 0x49];
// The offset bytes a multi-memory load takes, some of them opcodes.
const OFFSETS = [0x0e, 0x03, 0x02, 0x41, 0x0c, 0x04, 0x01];

// mulberry32: the same numbers for a seed on every machine.
function random(seed: number): () => number {
  let state = seed;
  return () => {
    // Kept to 32 bits, as the reference implementation keeps it.
    state = Math.imul(1, state + 0x6d2b79f5);
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

class Writer {
  out: number[] = [];
  readonly #next: () => number;

  constructor(
    seed: number,
    readonly counting: boolean,
    readonly multi: boolean,
  ) {
    this.#next = random(seed);
  }

  pick(n: number): number {
    return Math.floor(this.#next() * n);
  }

  ins(...bytes: number[]): void {
    if (this.counting) this.out.push(...INC);
    this.out.push(...bytes);
  }

  // An address in the first page, aligned for an i32.
  address(depth: number): void {
    expr(this, depth);
    this.ins(0x41, ...sleb(0xffcn));
    this.ins(0x71);
  }

  load(depth: number): void {
    this.address(depth);
    if (this.multi && this.pick(3) === 0) {
      this.ins(0x28, 0x42, 0, OFFSETS[this.pick(OFFSETS.length)]!);
    } else this.ins(0x28, 2, ...uleb(this.pick(2) === 0 ? 300 : 0));
  }
}

// Expressions leave one i32.
const LEAVES: ((w: Writer) => void)[] = [
  (w) => w.ins(0x41, ...sleb(BigInt(CONSTS[w.pick(CONSTS.length)]!))),
  (w) => w.ins(0x20, 2 + w.pick(4)),
  (w) => w.ins(0x23, 0),
];
const EXPRS: ((w: Writer, d: number) => void)[] = [
  ...LEAVES,
  (w, d) => {
    expr(w, d - 1);
    expr(w, d - 1);
    w.ins(BINARY[w.pick(BINARY.length)]!);
  },
  (w, d) => w.load(d - 1),
  (w, d) => {
    expr(w, d - 1);
    w.ins(0x45);
  },
  (w, d) => {
    for (let n = 0; n < 3; n++) expr(w, d - 1);
    w.ins(0x1b);
  },
  (w, d) => {
    expr(w, d - 1);
    w.ins(0x04, 0x7f);
    expr(w, d - 1);
    w.ins(0x05);
    expr(w, d - 1);
    w.ins(0x0b);
  },
  (w, d) => {
    w.ins(0x3f, 0);
    expr(w, d - 1);
    w.ins(0xc0);
    w.ins(0x6a);
  },
];

function expr(w: Writer, depth: number): void {
  const choices = depth <= 0 ? LEAVES : EXPRS;
  choices[w.pick(choices.length)]!(w, depth);
}

// What a statement may branch to, innermost first: true for a loop, a
// branch to which goes round again.
type Labels = readonly boolean[];
type Statement = (w: Writer, d: number, labels: Labels, self: number) => void;

function block(w: Writer, d: number, labels: Labels, self: number): void {
  w.ins(0x02, 0x40);
  statements(w, d - 1, [false, ...labels], self);
  w.ins(0x0b);
}

function branchIf(w: Writer, d: number, labels: Labels, self: number): void {
  expr(w, 2);
  w.ins(0x04, 0x40);
  statements(w, d - 1, [false, ...labels], self);
  if (w.pick(2) === 1) {
    w.ins(0x05);
    statements(w, d - 1, [false, ...labels], self);
  }
  w.ins(0x0b);
}

// A loop that goes round 1 to 6 times, counting down a local of its own.
function counted(w: Writer, d: number, labels: Labels, self: number): void {
  const counter = 7 + Math.min(3, labels.filter(Boolean).length);
  w.ins(0x41, 1 + w.pick(6));
  w.ins(0x21, counter);
  w.ins(0x03, 0x40);
  statements(w, d - 1, [true, ...labels], self);
  w.ins(0x20, counter);
  w.ins(0x41, 1);
  w.ins(0x6b);
  w.ins(0x22, counter);
  w.ins(0x0d, 0);
  w.ins(0x0b);
}

// A branch; to a loop's own label only rarely, since that never ends.
function branch(w: Writer, _d: number, labels: Labels): void {
  if (labels.length === 0) return w.ins(0x01);
  const to = w.pick(labels.length);
  if (labels[to] === true && w.pick(40) !== 0) return w.ins(0x01);
  w.ins(0x0c, to);
}

function table(w: Writer, _d: number, labels: Labels): void {
  const blocks = labels.flatMap((loop, at) => (loop ? [] : [at]));
  expr(w, 1);
  if (blocks.length === 0) return w.ins(0x1a);
  const to = () => blocks[w.pick(blocks.length)]!;
  w.ins(0x0e, 2, to(), to(), to());
}

// A memory.fill or memory.copy of up to 1023 bytes within the first page.
function bulk(w: Writer): void {
  const copy = w.pick(2) === 1;
  // fill: where, the byte, how many; copy: where to, where from, how many.
  for (const mask of [0x7ff, copy ? 0x7ff : 0, 0x3ff]) {
    expr(w, 1);
    if (mask === 0) continue;
    w.ins(0x41, ...sleb(BigInt(mask)));
    w.ins(0x71);
  }
  w.ins(...(copy ? [0xfc, 0x0a, 0, 0] : [0xfc, 0x0b, 0]));
}

const STATEMENTS: Statement[] = [
  (w) => w.ins(0x01),
  (w) => {
    expr(w, 2);
    w.ins(0x21, 2 + w.pick(4));
  },
  (w) => {
    expr(w, 2);
    w.ins(0x24, 0);
  },
  (w) => {
    expr(w, 2);
    w.ins(0x1a);
  },
  (w) => {
    w.address(1);
    expr(w, 2);
    w.ins(0x36, 2, 0);
  },
  block,
  branchIf,
  counted,
  counted,
  branch,
  table,
  bulk,
  (w, _d, labels) => {
    if (labels.length === 0) return w.ins(0x01);
    expr(w, 1);
    w.ins(0x0d, w.pick(labels.length));
  },
  (w, _d, _l, self) => {
    if (self < HELPERS) w.ins(0x10, self + 1 + w.pick(HELPERS - self));
  },
  (w) => {
    w.ins(0x42, ...sleb(-(2n ** 62n) + BigInt(w.pick(1000))));
    w.ins(0x20, 6);
    w.ins(0x7c);
    w.ins(0x21, 6);
  },
  (w) => {
    w.ins(0x41, 0);
    w.ins(0x40, 0);
    w.ins(0x1a);
  },
  (w) => w.ins(w.pick(60) === 0 ? 0x00 : 0x01),
];

function statements(w: Writer, d: number, labels: Labels, self: number): void {
  const simple = 5;
  for (let n = 1 + w.pick(4); n > 0; n--) {
    const choices = d <= 0 ? simple : STATEMENTS.length;
    STATEMENTS[w.pick(choices)]!(w, d, labels, self);
  }
}

// f answers what its locals, the global and the first word of memory came
// to, and the i64 local; locals 0 to 5 and 7 to 10 are i32, 6 an i64.
const ANSWER = [
  [0x20, 2],
  [0x20, 3],
  [0x73],
  [0x23, 0],
  [0x73],
  [0x41, 0],
  [0x28, 2, 0],
  [0x73],
  [0xad],
  [0x20, 6],
  [0x7c],
];

export function program(
  seed: number,
  counting: boolean,
  multi: boolean,
): Uint8Array {
  const w = new Writer(seed, counting, multi);
  const bodies: number[][] = [];
  for (let self = 0; self <= HELPERS; self++) {
    w.out = [];
    statements(w, 3, [], self);
    if (self === 0) for (const op of ANSWER) w.ins(...op);
    const body = [3, 6, 0x7f, 1, 0x7e, 4, 0x7f, ...w.out, 0x0b];
    bodies.push([...uleb(body.length), ...body]);
  }
  const memory = [...text("env"), ...text("memory"), 0x02, 0x01, 1, 2];
  const globals = [
    [0x7f, 1, 0x41, 0, 0x0b],
    [0x7e, 1, 0x42, 0, 0x0b],
  ];
  // prettier-ignore
  return Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, vec([[0x60, 0, 1, 0x7e], [0x60, 0, 0]])),
    ...section(2, vec([memory])),
    ...section(3, vec([[0], ...Array.from({ length: HELPERS }, () => [1])])),
    ...section(6, vec(globals)),
    ...section(7, vec([[...text("f"), 0, 0], [...text("count"), 3, 1]])),
    ...section(10, vec(bodies)),
  ]);
}
