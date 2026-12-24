import { readFileSync } from "node:fs";
import { FUEL, FUEL_GLOBAL, meter, START } from "../definition/fuel.ts";
import { wasm } from "../definition/wasm.ts";
import { refusedOf, type Subject } from "./subjects-common.ts";

// Function ABI 1's subjects (rows under wasm/ in the protocol's corpus): a
// library loaded and called as the host calls it (`sdk.wasm.call`), and a
// library metered and called with its fuel read (`sdk.wasm.meter`). A
// library is given as hex, or as a committed fixture by its path from the
// repository's root, which the manifest pins by hash.

export type ModuleGiven =
  { readonly hex: string } | { readonly fixture: string };

const ROOT = new URL("../../../../../", import.meta.url);

export function bytesOf(module: ModuleGiven): Uint8Array {
  if ("fixture" in module) {
    return new Uint8Array(readFileSync(new URL(module.fixture, ROOT)));
  }
  return Uint8Array.from(Buffer.from(module.hex, "hex"));
}

// A library refused by its code, with what the meter found when it was an
// instruction it cannot meter (r[abi.codes]).
function refusalOf(error: unknown): object {
  const { code, found } = error as { code?: unknown; found?: unknown };
  if (typeof code !== "string") throw error;
  return { refused: { code }, ...(found === undefined ? {} : { found }) };
}

interface CallGiven {
  readonly module: ModuleGiven;
  readonly calls: readonly {
    readonly fn: string;
    readonly args: readonly unknown[];
  }[];
}

// One call's answer: its value, the error it answered, or its refusal by
// code with what the library said, when it said something.
function called(fn: (...args: unknown[]) => unknown, args: readonly unknown[]) {
  try {
    return { ok: fn(...args) ?? null };
  } catch (error) {
    const { code, said } = error as { code?: unknown; said?: unknown };
    if (typeof code !== "string") return { error: (error as Error).message };
    return { refused: { code }, ...(said === undefined ? {} : { said }) };
  }
}

async function call(given: CallGiven): Promise<unknown> {
  const loading = wasm(bytesOf(given.module)).then(
    (library) => ({ library }),
    (error: unknown) => ({ error }),
  );
  const loaded = await loading;
  if ("error" in loaded) return refusalOf(loaded.error);
  const { library } = loaded;
  const calls = given.calls.map(({ fn, args }) => {
    const found = refusedOf(() => library.fn<unknown[]>(fn));
    return "refused" in found ? found : called(found.value, args);
  });
  return { functions: library.functions, calls };
}

interface MeterGiven {
  readonly module: ModuleGiven;
  readonly memory: WebAssembly.MemoryDescriptor;
  // `input`: the UTF-8 JSON text the call is handed, as text, so the bytes
  // (and so the fuel) do not hang on how a runner re-encodes the row.
  // `direct`: the export is called with no arguments and nothing allocated.
  readonly calls: readonly {
    readonly fn: string;
    readonly input?: string;
    readonly direct?: true;
  }[];
  // Each call is also made on the library as shipped, and metered again.
  readonly shipped?: true;
}

const decoder = new TextDecoder();
const read = (memory: WebAssembly.Memory, packed: bigint): string =>
  decoder.decode(
    new Uint8Array(
      memory.buffer,
      Number(packed >> 32n),
      Number(packed & 0xffff_ffffn),
    ),
  );

type Exports = Record<string, unknown> & {
  readonly alloc: (length: number) => number;
  readonly trap_message?: () => bigint;
};

// What a call answered or its trap said (`trap: <trap_message>`), and the
// fuel it spent, the call made as ABI 1 makes it. The clock example's import
// is served here, since only `wasm` refuses it.
function metered(module: WebAssembly.Module, given: MeterGiven, at: number) {
  const { fn, input, direct } = given.calls[at]!;
  const memory = new WebAssembly.Memory(given.memory);
  const instance = new WebAssembly.Instance(module, {
    env: { memory, now: () => 1 },
  });
  const exports = instance.exports as Exports;
  let said: string;
  try {
    if (direct) said = String((exports[fn] as () => bigint)());
    else {
      (exports[START] as (() => void) | undefined)?.();
      const text = new TextEncoder().encode(input ?? "null");
      const ptr = exports.alloc(text.length);
      new Uint8Array(memory.buffer, ptr, text.length).set(text);
      said = read(
        memory,
        (exports[fn] as (p: number, n: number) => bigint)(ptr, text.length),
      );
    }
  } catch {
    said = `trap: ${exports.trap_message ? read(memory, exports.trap_message()) : ""}`;
  }
  const fuel = exports[FUEL_GLOBAL] as WebAssembly.Global | undefined;
  return { said, spent: fuel ? Number(FUEL - (fuel.value as bigint)) : 0 };
}

function meterCalls(given: MeterGiven): unknown {
  const bytes = bytesOf(given.module);
  const valid = WebAssembly.validate(bytes);
  let rewritten: Uint8Array;
  try {
    rewritten = meter(bytes);
  } catch (error) {
    return { valid, ...refusalOf(error) };
  }
  const module = new WebAssembly.Module(rewritten);
  const shipped = given.shipped ? new WebAssembly.Module(bytes) : undefined;
  const calls = given.calls.map((_, at) => {
    const once = metered(module, given, at);
    if (!shipped) return once;
    const again = metered(module, given, at).spent;
    return { ...once, shipped: metered(shipped, given, at).said, again };
  });
  return { valid, calls };
}

export const WASM_SUBJECTS: Readonly<Record<string, Subject>> = {
  "sdk.wasm.call": (given) => call(given as CallGiven),
  "sdk.wasm.meter": (given) => meterCalls(given as MeterGiven),
};
