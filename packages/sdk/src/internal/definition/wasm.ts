import { FUEL, FUEL_GLOBAL, meter, START } from "./fuel.ts";
import { Reader, sectionsOf } from "./instructions.ts";
import { refusal } from "./refusal.ts";
import { sha256Hex } from "./sha256.ts";

// A WebAssembly library's exports as functions a definition holds, under
// function ABI 1. The library imports its memory and
// nothing else, so it reaches neither the host nor a clock; each call gets
// a fresh instance over zeroed memory, so no call sees another's state.
// What it answers depends on its input alone. A call may spend FUEL, which
// the library, rewritten at load, counts itself (fuel.ts); past it the call
// fails.

export interface WasmLibrary {
  // The functions it exports, by name.
  readonly functions: readonly string[];
  // One of them, JSON in and out. One argument reaches it as itself,
  // several as a list. `{ "error": message }` throws `message`, as an arrow
  // would; a trap throws what the library's panic said, and a call that
  // spends more than its fuel throws that it ran out.
  fn<A extends unknown[] = [unknown], O = unknown>(
    name: string,
  ): (...args: A) => O;
}

// What a definition's hash reads for a wasm function: its library's bytes
// and its export name, never its source.
export interface WasmAddress {
  readonly wasm: string;
  readonly export: string;
}

const addresses = new WeakMap<object, WasmAddress>();
const libraries = new WeakSet<object>();

export function isWasmLibrary(value: object): value is WasmLibrary {
  return libraries.has(value);
}

export function wasmAddress(fn: object): WasmAddress | undefined {
  return addresses.get(fn);
}

interface Abi {
  readonly alloc: (length: number) => number;
  readonly trap_message?: () => bigint;
}

const PAGE = 65_536;
const RESERVED = new Set(["alloc", "trap_message"]);
const HOST = "corbits_";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

// The limits `env.memory` is declared with, read from the import section,
// which holds that one import: the host makes the memory, and it must fit.
function memoryLimits(bytes: Uint8Array): WebAssembly.MemoryDescriptor {
  const r = new Reader(sectionsOf(bytes).find((s) => s.id === 2)!.body);
  const name = (): void => {
    const length = r.leb();
    r.at += length;
  };
  // The count, the names "env" and "memory", the kind.
  r.skip();
  name();
  name();
  r.at += 1;
  const flags = r.leb();
  const initial = r.leb();
  return (flags & 1) === 0 ? { initial } : { initial, maximum: r.leb() };
}

function refuseImports(module: WebAssembly.Module): void {
  const imports = WebAssembly.Module.imports(module);
  const other = imports.filter(
    (i) => !(i.module === "env" && i.name === "memory" && i.kind === "memory"),
  );
  if (other.length > 0) {
    const names = other.map((i) => `${i.module}.${i.name} (${i.kind})`);
    throw refusal(
      `wasm: the library imports ${names.join(", ")}; a function may import only env.memory`,
      "imports-other",
    );
  }
  if (imports.length === 0) {
    throw refusal(
      "wasm: the library does not import env.memory; link it with --import-memory (function ABI 1)",
      "no-memory",
    );
  }
}

export function read(memory: WebAssembly.Memory, packed: bigint): string {
  const at = Number(packed >> 32n);
  const length = Number(packed & 0xffff_ffffn);
  return decoder.decode(new Uint8Array(memory.buffer, at, length));
}

// The functions the library exports for calling, refusing a library with
// no `alloc` or with a name of the host's.
function functionsOf(module: WebAssembly.Module): string[] {
  const exported = WebAssembly.Module.exports(module);
  if (!exported.some((e) => e.name === "alloc" && e.kind === "function")) {
    throw refusal("wasm: the library exports no alloc(length)", "no-alloc");
  }
  const host = exported.filter((e) => e.name.startsWith(HOST));
  if (host.length > 0) {
    throw refusal(
      `wasm: the library exports ${host.map((e) => e.name).join(", ")}; names beginning ${HOST} are the host's (function ABI 1)`,
      "host-name",
    );
  }
  return exported
    .filter((e) => e.kind === "function" && !RESERVED.has(e.name))
    .map((e) => e.name);
}

// The fuel left after a trap is read before `trap_message`, which spends
// from it too; when that fails as well, the trap speaks for itself.
function failure(
  name: string,
  instance: WebAssembly.Instance,
  memory: WebAssembly.Memory,
  trap: unknown,
): Error {
  const fuel = instance.exports[FUEL_GLOBAL] as WebAssembly.Global;
  if ((fuel.value as bigint) < 0n) {
    return refusal(
      `wasm function ${name}: ran out of fuel (${FUEL} a call, fixed by function ABI 1): give the call less to do (a map step calls the function once per item) or do the work in a tool`,
      "out-of-fuel",
      { cause: trap },
    );
  }
  const abi = instance.exports as unknown as Abi;
  let why: string;
  try {
    why = abi.trap_message ? read(memory, abi.trap_message()) : "";
  } catch {
    why = "";
  }
  // What the library said is data a row matches; the engine's own words
  // for a trap are not (r[abi.codes]).
  const said = why ? { said: why } : {};
  return refusal(`wasm function ${name}: ${why || String(trap)}`, "trap", {
    cause: trap,
    ...said,
  });
}

type Said = { ok: unknown } | { error: string };

// One call per instance, each over the memory zeroed. A memory that grew
// cannot shrink, so it is not used again; zeroing the one there is costs far
// less than making one.
class Calls {
  private memory: WebAssembly.Memory;

  constructor(
    private readonly module: WebAssembly.Module,
    private readonly limits: WebAssembly.MemoryDescriptor,
  ) {
    this.memory = new WebAssembly.Memory(limits);
  }

  call(name: string, args: readonly unknown[]): unknown {
    if (this.memory.buffer.byteLength === this.limits.initial * PAGE) {
      new Uint8Array(this.memory.buffer).fill(0);
    } else {
      this.memory = new WebAssembly.Memory(this.limits);
    }
    const memory = this.memory;
    const instance = new WebAssembly.Instance(this.module, {
      env: { memory },
    });
    const exports = instance.exports;
    const input = encoder.encode(
      JSON.stringify(args.length > 1 ? args : args[0]) ?? "null",
    );
    let said: Said;
    try {
      // The start function, `alloc` and the function, all on the call's fuel.
      (exports[START] as (() => void) | undefined)?.();
      const at = (exports as unknown as Abi).alloc(input.length);
      new Uint8Array(memory.buffer, at, input.length).set(input);
      const fn = exports[name] as (at: number, n: number) => bigint;
      said = JSON.parse(read(memory, fn(at, input.length))) as Said;
    } catch (trap) {
      throw failure(name, instance, memory, trap);
    }
    if ("error" in said) throw new Error(said.error);
    return said.ok;
  }
}

// Loads a library of functions, refusing one that is not valid as shipped,
// imports anything but its memory, declares that memory no maximum, exports
// no `alloc` or a name of the host's, or uses an instruction the meter
// cannot count. Calls run the metered library; the hash reads the bytes given.
export async function wasm(bytes: Uint8Array): Promise<WasmLibrary> {
  const shipped = await WebAssembly.compile(bytes).catch((error: unknown) => {
    // The engine's own error, coded as every other refusal is.
    throw Object.assign(error as Error, { code: "invalid" });
  });
  refuseImports(shipped);
  const functions = functionsOf(shipped);
  const limits = memoryLimits(bytes);
  if (limits.maximum === undefined) {
    throw refusal(
      "wasm: env.memory declares no maximum; link it with --max-memory (function ABI 1)",
      "no-maximum",
    );
  }
  const calls = new Calls(await WebAssembly.compile(meter(bytes)), limits);
  const hash = `sha256-${sha256Hex(bytes)}`;
  const loaded: WasmLibrary = {
    functions,
    fn<A extends unknown[], O>(name: string): (...args: A) => O {
      if (!functions.includes(name)) {
        throw refusal(
          `wasm: the library exports no function ${name}; it exports ${functions.join(", ")}`,
          "unknown-function",
        );
      }
      const fn = (...args: A): O => calls.call(name, args) as O;
      addresses.set(fn, { wasm: hash, export: name });
      return fn;
    },
  };
  libraries.add(loaded);
  return loaded;
}
