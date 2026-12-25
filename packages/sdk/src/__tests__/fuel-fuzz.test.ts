// The meter, against programs it did not choose: seeded random programs from
// the engine's grammar (fuel-programs.ts). Each is metered or refused; one
// metered is valid, answers what it answers unmetered, spends at least one
// unit per instruction it ran, and, when it would never return, is stopped.

import { expect, test } from "bun:test";
import { FUEL_GLOBAL, meter } from "../internal/definition/fuel.ts";
import { program } from "./fuel-programs.ts";

// What a call may spend here: enough for any program that ends, little
// enough that one that never does is stopped at once.
const BUDGET = 100_000n;

interface Ran {
  // The answer or the trap, and a checksum of memory after it.
  readonly said: string;
  readonly left: bigint;
  readonly count: bigint;
}

function run(bytes: Uint8Array): Ran {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 2 });
  const module = new WebAssembly.Module(bytes);
  const { exports } = new WebAssembly.Instance(module, { env: { memory } });
  const fuel = exports[FUEL_GLOBAL] as WebAssembly.Global | undefined;
  if (fuel) fuel.value = BUDGET;
  let said: string;
  try {
    said = String((exports["f"] as () => bigint)());
  } catch (error) {
    said = `trap: ${(error as Error).message}`;
  }
  const sum = new Uint8Array(memory.buffer).reduce(
    (a, b) => (a * 31 + b) >>> 0,
    0,
  );
  return {
    said: `${said}, memory ${String(sum)}`,
    left: (fuel?.value as bigint | undefined) ?? 0n,
    count: (exports["count"] as WebAssembly.Global).value as bigint,
  };
}

type Outcome = "refused" | "stopped" | "ran" | "invalid" | "differs";

// What became of one seed's program, and whether it was undercharged.
function check(seed: number, multi: boolean): [Outcome, boolean] {
  const plain = program(seed, false, multi);
  let metered: Uint8Array;
  try {
    metered = meter(plain);
  } catch {
    return ["refused", false];
  }
  if (!WebAssembly.validate(metered)) return ["invalid", false];
  const charged = run(metered);
  if (charged.left < 0n) return ["stopped", false];
  const counted = run(program(seed, true, multi));
  const same =
    run(plain).said === charged.said && counted.said === charged.said;
  return [same ? "ran" : "differs", BUDGET - charged.left < counted.count];
}

function tally(seeds: number, multi: boolean) {
  const outcomes = { refused: 0, stopped: 0, ran: 0, invalid: 0, differs: 0 };
  let undercharged = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const [outcome, under] = check(seed, multi);
    outcomes[outcome] += 1;
    if (under) undercharged += 1;
  }
  return { ...outcomes, undercharged };
}

// Each test takes about half a second alone; the suite runs files side by
// side, so it is given room.
const ROOM = { timeout: 30_000 };

test(
  "every program the generator writes is metered exactly, and one that never returns is stopped [abi.library.never-unmetered][abi.fuel.region]",
  () => {
    const found = tally(300, false);
    expect(found).toMatchObject({ refused: 0, invalid: 0, differs: 0 });
    expect(found.undercharged).toBe(0);
    expect(found.stopped).toBeGreaterThan(0);
  },
  ROOM,
);

test(
  "a program that names a memory on a load is refused, and every other is metered exactly [abi.library.unread-encoding]",
  () => {
    const found = tally(300, true);
    expect(found).toMatchObject({ invalid: 0, differs: 0, undercharged: 0 });
    expect(found.refused).toBeGreaterThan(0);
    expect(found.ran).toBeGreaterThan(0);
  },
  ROOM,
);
