// WebAssembly libraries written byte by byte, small enough to read: each
// imports `env.memory` (one page, two at most) unless told not to, exports
// `alloc`, which always answers 1024, and the functions given, each
// `(ptr, len) -> i64`.

export interface Fixture {
  readonly functions: Readonly<Record<string, readonly number[]>>;
  // Text placed in memory at an address when the library is instantiated.
  readonly data?: readonly (readonly [number, string])[];
  readonly memory?: false;
  // In pages; `false` declares none.
  readonly maximum?: number | false;
  // Functions imported from `env`, by name.
  readonly imports?: readonly string[];
  // The body of `alloc`, `(len) -> i32`, or `false` for none.
  readonly alloc?: readonly number[] | false;
}

export const uleb = (n: number): number[] => {
  const out: number[] = [];
  let rest = n;
  do {
    const byte = rest & 0x7f;
    rest >>>= 7;
    out.push(rest === 0 ? byte : byte | 0x80);
  } while (rest !== 0);
  return out;
};

export const sleb = (n: bigint): number[] => {
  const out: number[] = [];
  let rest = n;
  for (;;) {
    const byte = Number(rest & 0x7fn);
    rest >>= 7n;
    const sign = (byte & 0x40) !== 0;
    const done = (rest === 0n && !sign) || (rest === -1n && sign);
    out.push(done ? byte : byte | 0x80);
    if (done) return out;
  }
};

export const text = (s: string): number[] => {
  const bytes = [...new TextEncoder().encode(s)];
  return [...uleb(bytes.length), ...bytes];
};
export const vec = (items: readonly number[][]): number[] => [
  ...uleb(items.length),
  ...items.flat(),
];
export const section = (id: number, body: number[]): number[] => [
  id,
  ...uleb(body.length),
  ...body,
];
const body = (code: readonly number[]): number[] => {
  const all = [0x00, ...code, 0x0b];
  return [...uleb(all.length), ...all];
};

const I32 = 0x7f;
const I64 = 0x7e;
const TYPES = [
  [0x60, ...vec([[I32]]), ...vec([[I32]])],
  [0x60, ...vec([[I32], [I32]]), ...vec([[I64]])],
  [0x60, 0x00, 0x00],
];

function importsOf(fixture: Fixture): number[][] {
  const { maximum = 2 } = fixture;
  const limits = maximum === false ? [0x00, 1] : [0x01, 1, maximum];
  return [
    ...(fixture.memory === false
      ? []
      : [[...text("env"), ...text("memory"), 0x02, ...limits]]),
    ...(fixture.imports ?? []).map((name) =>
      text("env").concat(text(name), [0x00, 2]),
    ),
  ];
}

export function library(fixture: Fixture): Uint8Array {
  const { alloc = [0x41, ...sleb(1024n)] } = fixture;
  const own: (readonly [string, readonly number[], number])[] = [
    ...(alloc === false ? [] : [["alloc", alloc, 0] as const]),
    ...Object.entries(fixture.functions).map(
      ([name, code]) => [name, code, 1] as const,
    ),
  ];
  const first = (fixture.imports ?? []).length;
  const types = own.map(([, , type]) => [type]);
  const bodies = own.map(([, code]) => body(code));
  const data = (fixture.data ?? []).map(([at, s]) =>
    [0x00, 0x41].concat(sleb(BigInt(at)), [0x0b], text(s)),
  );
  // prettier-ignore
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, vec(TYPES)),
    ...section(2, vec(importsOf(fixture))),
    ...section(3, vec(types)),
    ...section(
      7,
      vec(own.map(([name], i) => text(name).concat([0x00, first + i]))),
    ),
    ...section(10, vec(bodies)),
    ...section(11, vec(data)),
  ]);
}

// The text at `at`, `length` bytes long, as a function answers it.
export const answer = (at: number, length: number): number[] => [
  0x42,
  ...sleb((BigInt(at) << 32n) | BigInt(length)),
];

export const TRAP = [0x00];
// Never returns.
export const SPIN = [0x03, 0x40, 0x0c, 0x00, 0x0b, 0x00];
